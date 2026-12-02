"""Async client for ElectricalAnalysisAPI with a bounded fan-out and an LRU cache."""
import asyncio
import time
from collections import OrderedDict

import httpx

from .metrics import METRICS

CACHEABLE_ERRORS = {409, 422}


class UpstreamError(Exception):
    """An error reported by ElectricalAnalysisAPI (keeps its status, code and message)."""

    def __init__(self, status, code, message, details=None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}

    def as_dict(self):
        return {"status": self.status, "code": self.code, "message": self.message, **self.details}


class ElectricalApiClient:
    def __init__(self, settings, transport=None):
        self.settings = settings
        self._client = httpx.AsyncClient(base_url=settings.api_url, timeout=settings.api_timeout,
                                         transport=transport)
        self._limit = asyncio.Semaphore(settings.api_concurrency)
        self._cache = OrderedDict()
        self._inflight = {}

    async def close(self):
        await self._client.aclose()

    # ------------------------------------------------------------------ low level
    async def _request(self, method, path, **kwargs):
        async with self._limit:
            started = time.perf_counter()
            try:
                response = await self._client.request(method, path, **kwargs)
            except httpx.HTTPError as error:
                METRICS.upstream(path, "error", time.perf_counter() - started)
                raise UpstreamError(502, "upstream_unavailable",
                                    f"ElectricalAnalysisAPI is unreachable: {error.__class__.__name__}") from error
            METRICS.upstream(path, response.status_code, time.perf_counter() - started)
        if response.status_code >= 400:
            try:
                body = response.json()
            except ValueError:
                body = {}
            details = {k: v for k, v in body.items() if k not in ("code", "message")}
            raise UpstreamError(response.status_code, body.get("code", "upstream_error"),
                                body.get("message", response.text[:200]), details)
        return response

    async def get_json(self, path, params=None, *, cache=True):
        """GET a JSON document. Datasets are immutable, so successful answers are cached."""
        key = (path, tuple(sorted((params or {}).items())))
        if cache and key in self._cache:
            self._cache.move_to_end(key)
            METRICS.cache_hit()
            cached = self._cache[key]
            if isinstance(cached, UpstreamError):
                raise cached
            return cached
        if cache and key in self._inflight:  # coalesce identical concurrent requests
            return await asyncio.shield(self._inflight[key])

        async def fetch():
            response = await self._request("GET", path, params=params)
            return response.json()

        task = asyncio.ensure_future(fetch())
        if cache:
            self._inflight[key] = task
        try:
            data = await task
        except UpstreamError as error:
            # 409/422 depend only on the immutable dataset and parameters: remember them too
            if cache and error.status in CACHEABLE_ERRORS:
                self._remember(key, error)
            raise
        finally:
            self._inflight.pop(key, None)
        if cache:
            self._remember(key, data)
        return data

    def _remember(self, key, value):
        METRICS.cache_miss()
        self._cache[key] = value
        while len(self._cache) > self.settings.cache_size:
            self._cache.popitem(last=False)

    async def get_json_or_error(self, path, params=None):
        """Like get_json but returns {"error": {...}} instead of raising: one failed panel
        must not hide the others (e.g. a dataset without equipment tables)."""
        try:
            return await self.get_json(path, params)
        except UpstreamError as error:
            return {"error": error.as_dict()}

    async def upload(self, body, content_type):
        response = await self._request("POST", "/v1/datasets", content=body,
                                       headers={"Content-Type": content_type})
        return response.json()

    async def ping(self):
        response = await self._request("GET", "/v1/readings/inspection-priority/surface")
        return response.status_code == 200

    # ------------------------------------------------------------------ dataset helpers
    def dataset_path(self, dataset_id, route):
        return f"/v1/datasets/{dataset_id}/{route}"

    async def all_readings(self, dataset_id, params):
        """Pull deduplicated readings page by page (max 1000 per page), in parallel."""
        route = self.dataset_path(dataset_id, "readings")
        first = await self.get_json(route, {**params, "limit": 1000, "offset": 0})
        total = min(first["total"], self.settings.max_readings)
        offsets = range(1000, total, 1000)
        pages = await asyncio.gather(*(self.get_json(route, {**params, "limit": 1000, "offset": offset})
                                       for offset in offsets))
        rows = [*first["readings"], *(row for page in pages for row in page["readings"])]
        return rows[:total], first["total"]

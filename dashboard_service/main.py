"""FastAPI application: dashboard page, chart-ready JSON API, health and metrics."""
import time
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID

from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from . import __version__
from .config import Settings
from .demo_data import generate, to_ndjson
from .metrics import METRICS
from .panels import PanelBuilder
from .registry import DatasetRegistry
from .upstream import ElectricalApiClient, UpstreamError

HERE = Path(__file__).parent
UPLOAD_TYPES = {"application/json", "application/x-ndjson"}


def valid_dataset_id(dataset_id):
    try:
        return str(UUID(dataset_id))
    except ValueError as error:
        raise HTTPException(404, {"code": "dataset_not_found", "message": "Dataset id must be a UUID"}) from error


def create_app(settings=None, transport=None):
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app):
        app.state.client = ElectricalApiClient(settings, transport=transport)
        app.state.panels = PanelBuilder(app.state.client, settings)
        yield
        await app.state.client.close()

    app = FastAPI(
        title="Electrical Analysis Dashboard",
        version=__version__,
        description="Візуалізація результатів ElectricalAnalysisAPI. "
                    "Панелі доступні як HTML-сторінка та як JSON для інших сервісів.",
        root_path=settings.root_path,
        lifespan=lifespan,
    )
    app.state.settings = settings
    registry = DatasetRegistry(settings.registry_file)
    templates = Jinja2Templates(directory=HERE / "templates")
    app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
    if settings.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins,
                           allow_methods=["GET", "POST", "DELETE"], allow_headers=["*"])

    @app.middleware("http")
    async def observe(request: Request, call_next):
        response = await call_next(request)
        METRICS.request(request.url.path, response.status_code)
        response.headers["Content-Security-Policy"] = "frame-ancestors " + " ".join(settings.frame_ancestors)
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(UpstreamError)
    async def upstream_error(_request, error: UpstreamError):
        return JSONResponse({"error": error.as_dict()}, status_code=error.status)

    @app.exception_handler(HTTPException)
    async def http_error(_request, error: HTTPException):
        detail = error.detail if isinstance(error.detail, dict) else {"code": "http_error", "message": error.detail}
        return JSONResponse({"error": {"status": error.status_code, **detail}}, status_code=error.status_code)

    # ------------------------------------------------------------------ page
    @app.get("/", response_class=HTMLResponse, include_in_schema=False)
    async def index(request: Request):
        return templates.TemplateResponse(request, "index.html", {
            "version": __version__, "default_dataset": settings.default_dataset,
            "timezone": settings.timezone,
        })

    # ------------------------------------------------------------------ operations
    @app.get("/healthz", tags=["operations"], summary="Liveness: the process answers")
    async def healthz():
        return {"status": "ok", "version": __version__}

    @app.get("/readyz", tags=["operations"], summary="Readiness: ElectricalAnalysisAPI is reachable")
    async def readyz(request: Request):
        started = time.perf_counter()
        try:
            await request.app.state.client.ping()
        except UpstreamError as error:
            return JSONResponse({"status": "unavailable", "upstream": settings.api_url,
                                 "error": error.as_dict()}, status_code=503)
        return {"status": "ready", "upstream": settings.api_url,
                "upstream_latency_ms": round((time.perf_counter() - started) * 1000, 1)}

    @app.get("/metrics", response_class=PlainTextResponse, tags=["operations"],
             summary="Prometheus metrics")
    async def metrics():
        return METRICS.render()

    @app.get("/api/v1/config", tags=["datasets"], summary="Public settings used by the page")
    async def public_config():
        return {"version": __version__, "default_dataset": settings.default_dataset,
                "timezone": settings.timezone, "panels": list(PanelBuilder.PANELS),
                "max_readings": settings.max_readings}

    # ------------------------------------------------------------------ datasets
    @app.get("/api/v1/datasets", tags=["datasets"], summary="Datasets known to the dashboard")
    async def list_datasets():
        return {"datasets": registry.list()}

    @app.post("/api/v1/datasets", status_code=201, tags=["datasets"],
              summary="Import a JSON/NDJSON dataset through the dashboard and register it")
    async def upload_dataset(request: Request, label: str = Query("", max_length=80)):
        content_type = request.headers.get("content-type", "").split(";")[0].strip()
        if content_type not in UPLOAD_TYPES:
            raise HTTPException(415, {"code": "unsupported_media_type",
                                      "message": "Use application/json or application/x-ndjson"})
        receipt = await request.app.state.client.upload(request.stream(), content_type)
        entry = registry.add(receipt["dataset_id"], label, receipt.get("counts"), source="upload")
        return {**receipt, "registry": entry}

    @app.post("/api/v1/datasets/demo", status_code=201, tags=["datasets"],
              summary="Generate the synthetic demo dataset and import it")
    async def upload_demo(request: Request, seed: int = Query(42)):
        body = to_ndjson(generate(seed)).encode("utf-8")
        receipt = await request.app.state.client.upload(body, "application/x-ndjson")
        entry = registry.add(receipt["dataset_id"], f"Демо-набір (seed {seed})", receipt.get("counts"),
                             source="demo")
        return {**receipt, "registry": entry}

    @app.post("/api/v1/datasets/register", status_code=201, tags=["datasets"],
              summary="Register a dataset that was imported into the API by another service")
    async def register_dataset(request: Request, payload: dict = Body(..., examples=[{
            "dataset_id": "456e1a2d-cff9-485d-897d-c9b6dae60403", "label": "Січень 2026"}])):
        dataset_id = valid_dataset_id(str(payload.get("dataset_id", "")))
        client = request.app.state.client
        try:  # the API has no metadata route; any dataset route tells 404 from "exists"
            await client.get_json(client.dataset_path(dataset_id, "readings/summary"), cache=False)
        except UpstreamError as error:
            if error.status == 404:
                raise
        return registry.add(dataset_id, str(payload.get("label", ""))[:80], source="register")

    @app.delete("/api/v1/datasets/{dataset_id}", tags=["datasets"],
                summary="Forget a dataset (the data stays in the API)")
    async def forget_dataset(dataset_id: str):
        if not registry.remove(valid_dataset_id(dataset_id)):
            raise HTTPException(404, {"code": "dataset_not_registered", "message": "Not in the registry"})
        return {"removed": dataset_id}

    # ------------------------------------------------------------------ panels
    @app.get("/api/v1/datasets/{dataset_id}/panels/{panel}", tags=["panels"],
             summary="Chart-ready view model of one dashboard tab")
    async def panel_data(request: Request, dataset_id: str, panel: str):
        if panel not in PanelBuilder.PANELS:
            raise HTTPException(404, {"code": "panel_not_found",
                                      "message": f"Expected one of: {', '.join(PanelBuilder.PANELS)}"})
        params = dict(request.query_params)
        data = await request.app.state.panels.build(panel, valid_dataset_id(dataset_id), params)
        return {"dataset_id": dataset_id, "panel": panel, **data}

    return app


app = create_app()

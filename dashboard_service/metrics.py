"""Minimal Prometheus text-format metrics without extra dependencies."""
import re
import threading
from collections import defaultdict


def _route_label(path):
    # Collapse dataset ids so that metric cardinality stays bounded.
    return re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "{id}", path)


class Metrics:
    def __init__(self):
        self._lock = threading.Lock()
        self.requests = defaultdict(int)
        self.upstream_calls = defaultdict(int)
        self.upstream_seconds = defaultdict(float)
        self.cache = {"hit": 0, "miss": 0}

    def request(self, path, status):
        with self._lock:
            self.requests[(_route_label(path), str(status))] += 1

    def upstream(self, path, status, seconds):
        route = _route_label(path)
        with self._lock:
            self.upstream_calls[(route, str(status))] += 1
            self.upstream_seconds[route] += seconds

    def cache_hit(self):
        with self._lock:
            self.cache["hit"] += 1

    def cache_miss(self):
        with self._lock:
            self.cache["miss"] += 1

    def render(self):
        lines = [
            "# HELP dashboard_requests_total HTTP requests served by the dashboard.",
            "# TYPE dashboard_requests_total counter",
        ]
        with self._lock:
            for (path, status), value in sorted(self.requests.items()):
                lines.append(f'dashboard_requests_total{{path="{path}",status="{status}"}} {value}')
            lines += ["# HELP dashboard_upstream_requests_total Calls to ElectricalAnalysisAPI.",
                      "# TYPE dashboard_upstream_requests_total counter"]
            for (path, status), value in sorted(self.upstream_calls.items()):
                lines.append(f'dashboard_upstream_requests_total{{route="{path}",status="{status}"}} {value}')
            lines += ["# HELP dashboard_upstream_seconds_total Time spent waiting for ElectricalAnalysisAPI.",
                      "# TYPE dashboard_upstream_seconds_total counter"]
            for path, value in sorted(self.upstream_seconds.items()):
                lines.append(f'dashboard_upstream_seconds_total{{route="{path}"}} {value:.6f}')
            lines += ["# HELP dashboard_cache_total Analysis cache lookups.",
                      "# TYPE dashboard_cache_total counter"]
            for result, value in self.cache.items():
                lines.append(f'dashboard_cache_total{{result="{result}"}} {value}')
        return "\n".join(lines) + "\n"


METRICS = Metrics()

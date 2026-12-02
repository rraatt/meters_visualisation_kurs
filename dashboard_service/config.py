"""Runtime settings read from environment variables (12-factor style)."""
import os
import re
from dataclasses import dataclass, field
from pathlib import Path


def _list(value):
    """Split a comma- or space-separated environment value."""
    return [item for item in re.split(r"[,\s]+", value) if item]


@dataclass(frozen=True)
class Settings:
    # Base URL of ElectricalAnalysisAPI, without the /v1 suffix.
    api_url: str = "http://127.0.0.1:5000"
    # Timeout for one upstream call, seconds. SOM and cost models take ~1 s each.
    api_timeout: float = 120.0
    # Maximum number of upstream calls in flight (protects the API from fan-out bursts).
    api_concurrency: int = 6
    # Path prefix when served behind a reverse proxy (e.g. /dashboard). Used by FastAPI root_path.
    root_path: str = ""
    # JSON file with known dataset ids: the API itself has no "list datasets" route.
    registry_file: Path = Path("data/dashboard-registry.json")
    # Dataset selected when the page opens without ?dataset_id=.
    default_dataset: str = ""
    # Number of cached analysis responses. Imported datasets are immutable, so no TTL is needed.
    cache_size: int = 256
    # Upper bound of readings pulled for heatmap / histogram / box plots.
    max_readings: int = 50_000
    # Maximum meters evaluated for the inspection-priority overlay.
    max_priority_meters: int = 60
    # Local calendar for day/hour aggregations (the API stores UTC; peaks are local).
    timezone: str = "Europe/Kyiv"
    # Who may embed the dashboard in an <iframe> (CSP frame-ancestors).
    frame_ancestors: list = field(default_factory=lambda: ["'self'"])
    # Origins allowed to call the JSON API from a browser (CORS).
    cors_origins: list = field(default_factory=list)

    @classmethod
    def from_env(cls, env=os.environ):
        return cls(
            api_url=env.get("ELECTRICAL_API_URL", cls.api_url).rstrip("/"),
            api_timeout=float(env.get("DASHBOARD_API_TIMEOUT", cls.api_timeout)),
            api_concurrency=int(env.get("DASHBOARD_API_CONCURRENCY", cls.api_concurrency)),
            root_path=env.get("DASHBOARD_ROOT_PATH", "").rstrip("/"),
            registry_file=Path(env.get("DASHBOARD_REGISTRY_FILE", cls.registry_file)),
            default_dataset=env.get("DASHBOARD_DEFAULT_DATASET", ""),
            cache_size=int(env.get("DASHBOARD_CACHE_SIZE", cls.cache_size)),
            max_readings=int(env.get("DASHBOARD_MAX_READINGS", cls.max_readings)),
            max_priority_meters=int(env.get("DASHBOARD_MAX_PRIORITY_METERS", cls.max_priority_meters)),
            timezone=env.get("DASHBOARD_TIMEZONE", cls.timezone),
            frame_ancestors=_list(env.get("DASHBOARD_FRAME_ANCESTORS", "'self'")),
            cors_origins=_list(env.get("DASHBOARD_CORS_ORIGINS", "")),
        )

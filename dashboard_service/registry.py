"""Registry of dataset ids known to the dashboard.

ElectricalAnalysisAPI publishes datasets by id but has no listing route, so the
dashboard remembers ids that were uploaded through it or registered explicitly
by another service of the pipeline.
"""
import json
import threading
from datetime import datetime, timezone
from uuid import UUID


class DatasetRegistry:
    def __init__(self, path):
        self.path = path
        self._lock = threading.Lock()

    def _read(self):
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return []

    def _write(self, items):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self.path)

    def list(self):
        with self._lock:
            return self._read()

    def add(self, dataset_id, label="", counts=None, source="manual"):
        dataset_id = str(UUID(dataset_id))
        with self._lock:
            items = [item for item in self._read() if item["dataset_id"] != dataset_id]
            entry = {"dataset_id": dataset_id, "label": label or dataset_id[:8], "counts": counts or {},
                     "source": source, "registered_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            items.insert(0, entry)
            self._write(items)
            return entry

    def remove(self, dataset_id):
        with self._lock:
            items = self._read()
            kept = [item for item in items if item["dataset_id"] != dataset_id]
            self._write(kept)
            return len(kept) != len(items)

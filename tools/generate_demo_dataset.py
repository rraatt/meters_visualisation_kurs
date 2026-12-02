"""CLI wrapper: write the synthetic demo dataset to an NDJSON file.

    python tools/generate_demo_dataset.py data/demo_dataset.ndjson --seed 42
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dashboard_service.demo_data import main  # noqa: E402

if __name__ == "__main__":
    main()

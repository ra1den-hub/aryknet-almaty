"""Locations of shared data files. ARYKNET_DATA_DIR overrides the repo `data/` folder (e.g. in Docker)."""

from __future__ import annotations

import os
from pathlib import Path

DATA_DIR = Path(os.environ.get("ARYKNET_DATA_DIR") or Path(__file__).resolve().parents[2] / "data")
PARAMS_FILE = DATA_DIR / "model_params.json"
GRAPH_FILE = DATA_DIR / "aryk_graph.geojson"
SCENARIOS_FILE = DATA_DIR / "scenarios.json"
TOY_GRAPH_FILE = DATA_DIR / "fixtures" / "toy_aryk_graph.geojson"
GOLDEN_FILE = DATA_DIR / "fixtures" / "engine_golden.json"

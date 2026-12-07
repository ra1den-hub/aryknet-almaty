"""Locations of shared data files. ARYKNET_DATA_DIR overrides the repo `data/` folder (e.g. in Docker).

Area files live in data/areas/<id>/ (architecture §18.3). The list of area ids always comes from
data/areas.json, never from a request or a directory listing: `area_file()` refuses any other id, so a
user-supplied string can never become part of a path.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

DATA_DIR = Path(os.environ.get("ARYKNET_DATA_DIR") or Path(__file__).resolve().parents[2] / "data")
PARAMS_FILE = DATA_DIR / "model_params.json"
AREAS_FILE = DATA_DIR / "areas.json"
AREAS_DIR = DATA_DIR / "areas"
FIXTURES_DIR = DATA_DIR / "fixtures"
TOY_GRAPH_FILE = FIXTURES_DIR / "toy_aryk_graph.geojson"
TOY_DRAINS_FILE = FIXTURES_DIR / "toy_drains.geojson"
GOLDEN_FILE = FIXTURES_DIR / "engine_golden.json"  # toy + pilot, byte-stable since stage 1
GOLDEN_ALMALY_FILE = FIXTURES_DIR / "engine_golden_almaly.json"  # toy_drains + almaly

GRAPH_NAME = "aryk_graph.geojson"
SCENARIOS_NAME = "scenarios.json"
STREETS_NAME = "streets.geojson"
BUILDINGS_NAME = "buildings.geojson"
BOUNDARY_NAME = "boundary.geojson"
AREA_FILE_NAMES = frozenset({GRAPH_NAME, SCENARIOS_NAME, STREETS_NAME, BUILDINGS_NAME, BOUNDARY_NAME})


class UnknownArea(KeyError):
    """An area id that is not in data/areas.json."""


@lru_cache(maxsize=1)
def areas_registry() -> dict[str, Any]:
    """data/areas.json as is (read once)."""
    return json.loads(AREAS_FILE.read_text(encoding="utf-8"))


def area_ids() -> list[str]:
    """Every area id of areas.json, in file order (= photo attachment priority, §18.3)."""
    return list(areas_registry()["areas"])


def default_area() -> str:
    return str(areas_registry()["default"])


def area_file(area_id: str, name: str) -> Path:
    """data/areas/<id>/<name> for a registered id and a known file name; anything else raises."""
    if area_id not in areas_registry()["areas"]:
        raise UnknownArea(area_id)
    if name not in AREA_FILE_NAMES:
        raise ValueError(f"unknown area file {name!r}")
    return AREAS_DIR / area_id / name


def is_built(area_id: str) -> bool:
    """An area is built when its graph file exists (§18.3)."""
    return area_file(area_id, GRAPH_NAME).is_file()


def built_area_ids() -> list[str]:
    return [a for a in area_ids() if is_built(a)]


# The pilot: stage 1 files, used by the pilot golden and by tests written for the pilot.
GRAPH_FILE = AREAS_DIR / "pilot" / GRAPH_NAME
SCENARIOS_FILE = AREAS_DIR / "pilot" / SCENARIOS_NAME
STREETS_FILE = AREAS_DIR / "pilot" / STREETS_NAME
BUILDINGS_FILE = AREAS_DIR / "pilot" / BUILDINGS_NAME

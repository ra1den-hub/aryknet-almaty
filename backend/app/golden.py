"""Generate the engine goldens: inputs and outputs of the Python engine.

    data/fixtures/engine_golden.json         toy + pilot (byte-stable since stage 1)
    data/fixtures/engine_golden_almaly.json  toy_drains + almaly, each case with `breakdown`
                                             (graph_engine.drain_breakdown, architecture §18.4)

Usage: cd backend && uv run python -m app.golden [--check]

The TypeScript engine is checked against these files by vitest (architecture §6.5, §18.8);
pytest checks that the committed files equal a fresh computation.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from . import graph_engine as ge
from .paths import (
    GOLDEN_ALMALY_FILE,
    GOLDEN_FILE,
    GRAPH_FILE,
    GRAPH_NAME,
    PARAMS_FILE,
    SCENARIOS_FILE,
    SCENARIOS_NAME,
    TOY_DRAINS_FILE,
    TOY_GRAPH_FILE,
    area_file,
)

# Toy cases cover: a node without outgoing aryks (n003), k = 1, an overloaded outlet (n006), a sink (n005).
TOY_CASES: list[dict[str, Any]] = [
    {"id": "toy_clean_10", "input": {"rain_mm_h": 10, "duration_min": 30, "clog": {}}},
    {"id": "toy_clean_35", "input": {"rain_mm_h": 35, "duration_min": 30, "clog": {}}},
    {
        "id": "toy_clog_20",
        "input": {"rain_mm_h": 20, "duration_min": 30, "clog": {"a_n001_n002_L": 1.0, "a_n002_n004_R": 0.8}},
    },
    {
        "id": "toy_clog_60_long",
        "input": {"rain_mm_h": 60, "duration_min": 90, "clog": {"a_n004_n006_L": 1.0, "a_n001_n003_R": 0.3}},
    },
]


# toy_drains covers §18.4: an intermediate collector with surface_to, a river node taking street flow
# (inlet_fraction 1), a plain node with inlet_fraction 0.6, a boundary outlet with an assumed drain.
TOY_DRAINS_CASES: list[dict[str, Any]] = [
    {"id": "drains_clean_10", "input": {"rain_mm_h": 10, "duration_min": 30, "clog": {}}},
    {"id": "drains_clean_35", "input": {"rain_mm_h": 35, "duration_min": 30, "clog": {}}},
    {"id": "drains_clog_60", "input": {"rain_mm_h": 60, "duration_min": 30, "clog": {"a_n003_n004_L": 1.0}}},
    {"id": "drains_clog_35_long",
     "input": {"rain_mm_h": 35, "duration_min": 90, "clog": {"a_n005_n006_L": 0.8, "a_n001_n003_L": 0.5}}},
]


def _load_json(path) -> Any:
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def build_cases() -> list[dict[str, Any]]:
    params = _load_json(PARAMS_FILE)
    cases: list[dict[str, Any]] = []
    toy = ge.load_graph_file(TOY_GRAPH_FILE)
    for case in TOY_CASES:
        cases.append({"id": case["id"], "graph": "toy", "input": case["input"],
                      "output": ge.run(toy, params, case["input"])})
    # A missing pilot file is an error, not a reason to write a golden without the pilot.
    for path in (GRAPH_FILE, SCENARIOS_FILE):
        if not path.is_file():
            raise SystemExit(f"missing pilot data file: {path}")
    pilot = ge.load_graph_file(GRAPH_FILE)
    for sc in _load_json(SCENARIOS_FILE):
        inp = {"rain_mm_h": sc["rain_mm_h"], "duration_min": sc["duration_min"], "clog": sc["clog"]}
        cases.append({"id": sc["id"], "graph": "pilot", "input": inp, "output": ge.run(pilot, params, inp)})
    return cases


def build_almaly_cases() -> list[dict[str, Any]]:
    params = _load_json(PARAMS_FILE)
    cases: list[dict[str, Any]] = []
    toy = ge.load_graph_file(TOY_DRAINS_FILE)
    for case in TOY_DRAINS_CASES:
        out = ge.run(toy, params, case["input"])
        cases.append({"id": case["id"], "graph": "toy_drains", "input": case["input"], "output": out,
                      "breakdown": ge.drain_breakdown(toy, out)})
    graph_path, scenarios_path = area_file("almaly", GRAPH_NAME), area_file("almaly", SCENARIOS_NAME)
    for path in (graph_path, scenarios_path):
        if not path.is_file():
            raise SystemExit(f"missing almaly data file: {path}")
    almaly = ge.load_graph_file(graph_path)
    for sc in _load_json(scenarios_path):
        inp = {"rain_mm_h": sc["rain_mm_h"], "duration_min": sc["duration_min"], "clog": sc["clog"]}
        out = ge.run(almaly, params, inp)
        cases.append({"id": sc["id"], "graph": "almaly", "input": inp, "output": out,
                      "breakdown": ge.drain_breakdown(almaly, out)})
    return cases


def render(cases: list[dict[str, Any]]) -> str:
    return json.dumps(cases, ensure_ascii=False, indent=1) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="exit 1 if the committed golden is stale")
    args = ap.parse_args(argv)
    files = [(GOLDEN_FILE, render(build_cases())), (GOLDEN_ALMALY_FILE, render(build_almaly_cases()))]
    if args.check:
        stale = [path for path, text in files
                 if (path.read_text(encoding="utf-8") if path.exists() else "") != text]
        for path in stale:
            print(f"{path} is stale: run `uv run python -m app.golden`", file=sys.stderr)
        if stale:
            return 1
        print("golden is fresh")
        return 0
    for path, text in files:
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path} ({len(json.loads(text))} cases)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

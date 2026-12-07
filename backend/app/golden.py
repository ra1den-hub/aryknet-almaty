"""Generate data/fixtures/engine_golden.json: inputs and outputs of the Python engine.

Usage: cd backend && uv run python -m app.golden [--check]

The TypeScript engine is checked against this file by vitest (architecture §6.5);
pytest checks that the committed file equals a fresh computation.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from . import graph_engine as ge
from .paths import GOLDEN_FILE, GRAPH_FILE, PARAMS_FILE, SCENARIOS_FILE, TOY_GRAPH_FILE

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


def render(cases: list[dict[str, Any]]) -> str:
    return json.dumps(cases, ensure_ascii=False, indent=1) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="exit 1 if the committed golden is stale")
    args = ap.parse_args(argv)
    text = render(build_cases())
    if args.check:
        current = GOLDEN_FILE.read_text(encoding="utf-8") if GOLDEN_FILE.exists() else ""
        if current != text:
            print(f"{GOLDEN_FILE} is stale: run `uv run python -m app.golden`", file=sys.stderr)
            return 1
        print("golden is fresh")
        return 0
    GOLDEN_FILE.write_text(text, encoding="utf-8")
    print(f"wrote {GOLDEN_FILE} ({len(json.loads(text))} cases)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

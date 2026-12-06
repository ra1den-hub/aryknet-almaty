"""The committed engine_golden.json must equal a fresh engine run (architecture §6.5)."""

from __future__ import annotations

import json

from app import golden
from app.paths import GOLDEN_FILE


def test_golden_is_fresh():
    fresh = golden.render(golden.build_cases())
    committed = GOLDEN_FILE.read_text(encoding="utf-8")
    assert committed == fresh, "engine_golden.json is stale: run `cd backend && uv run python -m app.golden`"


def test_golden_covers_toy_cases():
    cases = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"))
    toy = [c for c in cases if c["graph"] == "toy"]
    assert len(toy) >= 3
    for c in cases:
        assert set(c) == {"id", "graph", "input", "output"}
        assert c["output"]["input"]["rain_mm_h"] == c["input"]["rain_mm_h"]

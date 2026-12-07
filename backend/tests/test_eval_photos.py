"""scripts/eval_photos.py: the metrics and the report, with a mock analyzer (no network, no real results)."""

from __future__ import annotations

import datetime as dt
import importlib.util
import sys
from pathlib import Path

import pytest

from app import photo_ai

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "eval_photos.py"


@pytest.fixture(scope="module")
def ev():
    spec = importlib.util.spec_from_file_location("eval_photos", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses look the module up while the class is created
    spec.loader.exec_module(module)
    return module


class EchoAnalyzer:
    """Returns the same fixed answer for every photo (a stand-in, not a model result)."""

    def __init__(self) -> None:
        self.calls = 0

    async def analyze(self, jpeg: bytes) -> photo_ai.AiResult:
        self.calls += 1
        assert jpeg.startswith(b"\xff\xd8\xff")  # the sanitised copy, as in the endpoint
        out = photo_ai.PhotoAIOutput(is_aryk=True, classes=["leaves"], culvert_narrowed=False, k_clog=0.5,
                                     confidence="low", explanation="тест")
        return photo_ai.AiResult(output=out, model="mock")


def test_without_key_exits_0_and_writes_nothing(ev, monkeypatch, tmp_path, capsys):
    for name in photo_ai.API_KEY_ENV_VARS:
        monkeypatch.delenv(name, raising=False)
    out = tmp_path / "eval.md"
    assert ev.main(["--out", str(out)]) == 0
    assert not out.exists()
    assert "ANTHROPIC_API_KEY" in capsys.readouterr().out


def test_expected_verdicts_from_labels(ev):
    assert ev.expected_verdicts({"classes": ["overflow", "culvert_inlet"], "k_clog_estimate": 0.2}) == {"flooded"}
    assert ev.expected_verdicts({"classes": ["leaves"], "k_clog_estimate": 0.5}) == {"clean"}
    assert ev.expected_verdicts({"classes": ["construction", "broken_lining"], "k_clog_estimate": None}) == {"repair"}
    # culvert narrowing is not in the labels: both readings are accepted
    assert ev.expected_verdicts({"classes": ["snow_ice", "culvert_inlet"], "k_clog_estimate": 0.9}) == {"clean", "repair"}


def test_metrics_and_report_with_mock(ev, tmp_path):
    import asyncio

    analyzer = EchoAnalyzer()
    rows = asyncio.run(ev.evaluate(analyzer))
    assert analyzer.calls == len(rows) == 9
    m = ev.metrics(rows)
    assert m["answered"] == 9 and m["errors"] == {}
    # leaves predicted everywhere: label has leaves on p01, p03, p05
    assert m["per_class"]["leaves"] == {"tp": 3, "fp": 6, "fn": 0, "precision": 3 / 9, "recall": 1.0}
    labelled = [0.5, 0.65, 0.2, 0.5, 0.85, 0.9, 0.7]
    assert m["k_clog_n"] == 7
    assert m["k_clog_mae"] == pytest.approx(sum(abs(k - 0.5) for k in labelled) / 7)
    # verdict always "clean": matches p03, p05, p07, p08, p09 (p03/p08/p09 are clean-or-repair)
    assert m["verdict_hits"] == 5
    text = ev.render(rows, m, "low", dt.datetime(2026, 12, 7, tzinfo=dt.UTC))
    assert "| p06 |" in text and "MAE" in text and "`mock`" in text

"""scripts/eval_chat.py: number extraction, grounding and the judge, without calling Claude."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import eval_chat as ev  # noqa: E402
from app import chat_ai  # noqa: E402
from app import main as app_main  # noqa: E402


def test_reply_numbers_reads_russian_formats():
    assert ev.reply_numbers("Зона 8 178 м³, ещё 575,2 м³ и 96 %; Назарбаева × Абая") == [8178, 575.2, 96]
    assert ev.reply_numbers("ливень 35 мм/ч, 60 мин") == [35, 60]
    assert ev.reply_numbers("Зоны:\n1. Абая: 16 357 м³.\n4) Сатпаева 7 м³") == [16357, 7]


def test_grounding_tolerates_rounding_only():
    allowed = {575.2, 96.0}
    assert ev.is_grounded(575, allowed) and ev.is_grounded(96, allowed)
    assert not ev.is_grounded(700, allowed)
    assert ev.is_grounded(2, set())  # small counts and levels are not checked


def _real_answer(case: ev.Case, scenario: dict) -> dict:
    view = app_main._area_view(case.area, case.lang)
    tools = chat_ai.Tools(view, chat_ai.Scenario(scenario["rain_mm_h"], scenario["duration_min"],
                                                 dict(scenario["clog"])), case.lang)
    sim = tools.run("run_simulation", {})
    top = sim["most_loaded_aryks"][0]
    reply = f"При {scenario['rain_mm_h']} мм/ч сильнее всего загружен арык на {top['street']}: {round(top['load'] * 100)} %."
    return {"reply": reply, "scenario": scenario, "tools_used": ["set_rain", "run_simulation"], "model": "m"}


def test_judge_passes_a_grounded_answer_and_flags_a_made_up_number():
    case = next(c for c in ev.CASES if c.id == "rain35")
    good = ev.Row(case)
    ev.judge(good, _real_answer(case, {"rain_mm_h": 35, "duration_min": 60, "clog": {}}))
    assert good.status == "ok", good.failures

    bad = ev.Row(case)
    out = _real_answer(case, {"rain_mm_h": 35, "duration_min": 60, "clog": {}})
    out["reply"] += " Зона у Абая 4321 м³."
    out["tools_used"] = ["run_simulation"]
    ev.judge(bad, out)
    assert bad.status == "fail"
    assert "не вызван `set_rain`" in bad.failures
    assert any("4321" in f for f in bad.failures)


def test_cases_are_well_formed():
    ids = [c.id for c in ev.CASES]
    assert len(ids) == len(set(ids)) and 10 <= len(ids) <= 15
    known = {t["name"] for t in chat_ai.TOOLS}
    for c in ev.CASES:
        assert set(c.must) <= known and set(c.must_not) <= known
        assert c.area in {"pilot", "almaly"} and c.messages[-1]["role"] == "user"

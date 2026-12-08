"""Photo analysis pipeline shared by POST /analyze-photo and scripts/eval_photos.py.

raw bytes -> photo_image.validate_and_sanitize (415) -> analyzer.analyze (Claude, 502) -> build_response
(server rules: verdict, classes order, k_clog rounding, explanation length).
"""

from __future__ import annotations

from typing import Any

from .photo_ai import EXPLANATION_MAX_CHARS, AiResult
from .photo_rules import compute_verdicts, ordered_classes


def clip_explanation(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= EXPLANATION_MAX_CHARS else text[: EXPLANATION_MAX_CHARS - 1].rstrip() + "…"


def build_response(ai: AiResult, location: dict[str, Any] | None, *, faces_blurred: int = 0,
                   plates_blurred: int = 0) -> dict[str, Any]:
    out = ai.output
    is_aryk = out.is_aryk
    classes = ordered_classes(out.classes) if is_aryk else []
    k_clog = round(out.k_clog, 2) if is_aryk else 0.0
    narrowed = bool(out.culvert_narrowed and "culvert_inlet" in classes)
    verdict, verdicts = compute_verdicts(is_aryk, classes, k_clog, narrowed)
    return {
        "is_aryk": is_aryk,
        "verdict": verdict,
        "verdicts": verdicts,
        "classes": classes,
        "k_clog": k_clog,
        "culvert_narrowed": narrowed,
        "confidence": out.confidence,
        "explanation": clip_explanation(out.explanation),
        "location": location,
        "privacy": {"faces_blurred": faces_blurred, "plates_blurred": plates_blurred},
        "model": ai.model,
        "source": "ai",
        "shared": False,
    }

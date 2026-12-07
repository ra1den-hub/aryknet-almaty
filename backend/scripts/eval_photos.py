"""Evaluate /analyze-photo against the manual labels of data/photos/photos.json.

Every photo goes through the same code as the endpoint: photo_image.validate_and_sanitize ->
photo_ai.ClaudePhotoAnalyzer.analyze -> photo.build_response (server verdict rules). The result is
compared with the human labels:

- MAE of k_clog on photos whose k_clog_estimate is not null;
- precision / recall per class (and micro-averaged);
- main verdict vs the verdict the same rules give for the manual labels. The labels have no
  "culvert clearly narrowed" flag, so where culvert_inlet decides between `repair` and `clean`/`ok`,
  both verdicts count as a match (the report marks those photos).

Run (one Claude request per photo, 9 today; needs ANTHROPIC_API_KEY, or ARYKNET_ANTHROPIC_API_KEY where the
first name is stripped, in the environment):
    cd backend && uv run python scripts/eval_photos.py [--effort low|medium|high] [--out ../docs/photo_eval.md]
Without a key it prints how to run it and exits with code 0, writing nothing.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from app import photo_ai  # noqa: E402
from app.paths import DATA_DIR, GRAPH_NAME, area_file, built_area_ids  # noqa: E402
from app.photo import build_response  # noqa: E402
from app.photo_image import validate_and_sanitize  # noqa: E402
from app.photo_rules import PHOTO_CLASSES, ArykIndex, compute_verdicts, locate_in_areas  # noqa: E402

PHOTOS_DIR = DATA_DIR / "photos"
DEFAULT_OUT = BACKEND.parent / "docs" / "photo_eval.md"


@dataclass
class Row:
    id: str
    label: dict[str, Any]
    result: dict[str, Any] | None = None
    error: str | None = None
    expected_verdicts: set[str] = field(default_factory=set)


def expected_verdicts(label: dict[str, Any]) -> set[str]:
    """Main verdicts the server rules allow for the manual label (narrowing unknown -> both)."""
    k = label.get("k_clog_estimate")
    return {compute_verdicts(True, label["classes"], k, narrowed)[0] for narrowed in (False, True)}


async def evaluate(analyzer: photo_ai.PhotoAnalyzer, photos_dir: Path = PHOTOS_DIR) -> list[Row]:
    meta = json.loads((photos_dir / "photos.json").read_text(encoding="utf-8"))
    indexes = [(a, ArykIndex(json.loads(area_file(a, GRAPH_NAME).read_text(encoding="utf-8"))))
               for a in built_area_ids()]
    rows = []
    for label in meta["photos"]:
        row = Row(id=label["id"], label=label, expected_verdicts=expected_verdicts(label))
        try:
            sanitized = validate_and_sanitize((photos_dir / label["file"]).read_bytes())
            ai = await analyzer.analyze(sanitized.jpeg)
            has_point = label.get("lat") is not None and label.get("lon") is not None
            location = locate_in_areas(indexes, label["lat"], label["lon"]) if has_point else None
            row.result = build_response(ai, location)
        except photo_ai.PhotoAIError as exc:
            row.error = exc.code
        except Exception as exc:  # report and continue: one bad photo must not hide the others
            row.error = type(exc).__name__
        rows.append(row)
    return rows


def metrics(rows: list[Row]) -> dict[str, Any]:
    done = [(r.label, r.result, r.expected_verdicts) for r in rows if r.result is not None]
    k_pairs = [(label["k_clog_estimate"], res["k_clog"]) for label, res, _ in done
               if label.get("k_clog_estimate") is not None]
    per_class = {}
    tp_all = fp_all = fn_all = 0
    for cls in PHOTO_CLASSES:
        tp = sum(1 for label, res, _ in done if cls in label["classes"] and cls in res["classes"])
        fp = sum(1 for label, res, _ in done if cls not in label["classes"] and cls in res["classes"])
        fn = sum(1 for label, res, _ in done if cls in label["classes"] and cls not in res["classes"])
        tp_all, fp_all, fn_all = tp_all + tp, fp_all + fp, fn_all + fn
        per_class[cls] = {"tp": tp, "fp": fp, "fn": fn,
                          "precision": tp / (tp + fp) if tp + fp else None,
                          "recall": tp / (tp + fn) if tp + fn else None}
    verdict_hits = sum(1 for _, res, expected in done if res["verdict"] in expected)
    return {
        "photos": len(rows),
        "answered": len(done),
        "errors": {r.id: r.error for r in rows if r.error},
        "is_aryk_accuracy": (sum(1 for _, res, _ in done if res["is_aryk"]) / len(done)) if done else None,
        "k_clog_mae": (sum(abs(a - b) for a, b in k_pairs) / len(k_pairs)) if k_pairs else None,
        "k_clog_n": len(k_pairs),
        "per_class": per_class,
        "micro_precision": tp_all / (tp_all + fp_all) if tp_all + fp_all else None,
        "micro_recall": tp_all / (tp_all + fn_all) if tp_all + fn_all else None,
        "verdict_accuracy": verdict_hits / len(done) if done else None,
        "verdict_hits": verdict_hits,
    }


def _f(value: float | None, digits: int = 2) -> str:
    return "—" if value is None else f"{value:.{digits}f}"


def render(rows: list[Row], m: dict[str, Any], effort: str, when: dt.datetime) -> str:
    models = sorted({r.result["model"] for r in rows if r.result})
    lines = [
        "# Оценка анализа фото (Claude vision) на ручной разметке",
        "",
        (f"Прогон: {when:%Y-%m-%d %H:%M} UTC, `backend/scripts/eval_photos.py`, модель запроса "
         f"`{photo_ai.MODEL}` (ответили: {', '.join(f'`{x}`' for x in models) or '—'}), effort `{effort}`."),
        ("Разметка `data/photos/photos.json` — глазомерная оценка человека, а не измерение. Фото всего "
         f"{m['photos']}: это проверка здравого смысла, а не статистически значимая оценка."),
        "",
        "## Итог",
        "",
        "| Метрика | Значение |",
        "|---|---|",
        f"| Ответов без ошибки | {m['answered']} из {m['photos']} |",
        f"| `is_aryk` = true (все фото — арыки) | {_f(m['is_aryk_accuracy'])} |",
        f"| MAE `k_clog` (фото с оценкой, n = {m['k_clog_n']}) | {_f(m['k_clog_mae'])} |",
        f"| Классы: micro precision / recall | {_f(m['micro_precision'])} / {_f(m['micro_recall'])} |",
        f"| Совпадение главного вердикта | {m['verdict_hits']} из {m['answered']} ({_f(m['verdict_accuracy'])}) |",
        "",
        "## Классы",
        "",
        "| Класс | TP | FP | FN | Precision | Recall |",
        "|---|---|---|---|---|---|",
    ]
    for cls, c in m["per_class"].items():
        lines.append(f"| `{cls}` | {c['tp']} | {c['fp']} | {c['fn']} | {_f(c['precision'])} | {_f(c['recall'])} |")
    lines += [
        "",
        "## По фото",
        "",
        "| Фото | Разметка: классы | ИИ: классы | k_clog разметка / ИИ | Вердикт по разметке | Вердикт ИИ | Уверенность |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        label_k = r.label.get("k_clog_estimate")
        expected = " / ".join(sorted(r.expected_verdicts)) + (" *" if len(r.expected_verdicts) > 1 else "")
        if r.result is None:
            lines.append(f"| {r.id} | {', '.join(r.label['classes'])} | ошибка: `{r.error}` | "
                         f"{_f(label_k)} / — | {expected} | — | — |")
            continue
        res = r.result
        lines.append(
            f"| {r.id} | {', '.join(r.label['classes'])} | {', '.join(res['classes']) or '—'} | "
            f"{_f(label_k)} / {_f(res['k_clog'])} | {expected} | {res['verdict']} | {res['confidence']} |")
    lines += [
        "",
        ("\\* В разметке нет признака «вход в трубу явно сужен», поэтому для таких фото засчитывается любой "
         "из двух вердиктов."),
        "",
        "Объяснения модели (`explanation`) в отчёт не включены: их можно посмотреть, повторив прогон.",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--effort", choices=["low", "medium", "high"], default=photo_ai.EFFORT)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)

    analyzer = photo_ai.default_analyzer(args.effort)
    if analyzer is None:
        count = len(json.loads((PHOTOS_DIR / "photos.json").read_text(encoding="utf-8"))["photos"])
        print("Ключ Claude не задан (ANTHROPIC_API_KEY или ARYKNET_ANTHROPIC_API_KEY): живой прогон пропущен,\n"
              "отчёт не записан.\n"
              "Чтобы оценить анализ фото: export ANTHROPIC_API_KEY=... (или ARYKNET_ANTHROPIC_API_KEY=..., если\n"
              "среда вырезает первое имя; ключ только в окружении), затем\n"
              "  cd backend && uv run python scripts/eval_photos.py\n"
              f"Будет {count} запросов к {photo_ai.MODEL}; результат — docs/photo_eval.md.")
        return 0
    rows = asyncio.run(evaluate(analyzer))
    m = metrics(rows)
    args.out.write_text(render(rows, m, args.effort, dt.datetime.now(dt.UTC)), encoding="utf-8")
    print(f"answered {m['answered']}/{m['photos']}, k_clog MAE {_f(m['k_clog_mae'])}, "
          f"verdict {m['verdict_hits']}/{m['answered']} -> {args.out}")
    return 0 if m["answered"] else 1


if __name__ == "__main__":
    sys.exit(main())

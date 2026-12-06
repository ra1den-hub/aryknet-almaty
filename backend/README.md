# ArykNet backend (этап 1)

FastAPI без состояния и без БД: граф, параметры и сценарии читаются из `../data/` один раз при старте. Модель — `app/graph_engine.py` (только stdlib), контракт — `docs/architecture.md` §6.3 и §7, Pydantic-схемы — `app/schemas.py`.

## Команды

```
uv sync                                                  # зависимости (Python ≥ 3.12)
uv run pytest -q                                         # все тесты
uv run python ../scripts/build_graph.py --area pilot     # пересобрать граф (сеть или --offline из scripts/.cache)
uv run python -m app.golden                              # перегенерировать data/fixtures/engine_golden.json
uv run python -m app.golden --check                      # exit 1, если golden устарел (для CI)
uv run uvicorn app.main:app --port 8000                  # API на http://127.0.0.1:8000, OpenAPI — /docs
```

После любого изменения модели или данных: `build_graph` → `app.golden` → `pytest` → `vitest` (frontend).

## Переменные окружения

| Имя | Обязательна | Назначение |
|---|---|---|
| `ARYKNET_DATA_DIR` | нет | путь к папке `data/` (по умолчанию `../data` относительно `backend/`; нужен в Docker) |
| `ARYKNET_DOCS` | нет | `1` (по умолчанию) — отдавать `/docs`, `/redoc`, `/openapi.json`; `0` — отключить (публичный стенд). Другое значение — ошибка при старте |
| `ANTHROPIC_API_KEY` | нет (этап 2) | ключ Claude для `/chat`; на этапе 1 не читается. Только в `.env`/секретах, никогда в коде |

## API

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/health` | `200 {"status": "ok", "model_version": "1", "area": "pilot"}` |
| GET | `/graph-state` | `200 {"graph": <aryk_graph.geojson>, "params": <model_params.json>, "scenarios": <scenarios.json>}` |
| POST | `/simulate` | тело `{"rain_mm_h": 0..200, "duration_min": 1..1440, "clog": {"<edge_id>": 0..1}}` (`clog` можно опустить) → `200`, результат §6.3 |
| POST | `/analyze-photo` | `501 {"detail": "TODO этап 2: YOLO → k_clog", "stage": 2}`, тело не читается |
| POST | `/chat` | `501 {"detail": "TODO этап 2: Claude tool use", "stage": 2}`, тело не читается |

Ошибки — формат FastAPI `{"detail": [{"type", "loc", "msg", "input"}]}`, статус `422`: выход за диапазон, лишние поля, неверный тип, `NaN`, неизвестный `edge_id` (`loc: ["body", "clog", "<id>"]`, `msg: "unknown edge id"`). Числа строгие: `rain_mm_h`, `duration_min` и значения `clog` — только JSON-числа (целые допустимы: `35`), `true`/`"30"`/`null` → `422 float_type`. В ответе 422 не больше 10 ошибок; `input` длиннее 100 символов заменяется строкой — началом его JSON-текста с `…`, строковые части `loc` обрезаются до 64 символов.

Тело больше 64 КБ — `413 {"detail": "request body too large"}`: сразу по `Content-Length`, а для chunked-запросов — по реально полученным байтам (ASGI-middleware `BodyLimit`). Заглушки этапа 2 тело не читают и отвечают `501` при любом теле.

CORS: только `http://localhost:5173` и `http://127.0.0.1:5173`, методы GET/POST, заголовок `Content-Type`, без credentials. Авторизации нет: пользовательских данных нет, расчёт — чистая функция.

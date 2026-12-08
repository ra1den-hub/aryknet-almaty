# ArykNet backend (этап 1 + анализ фото этапа 2)

FastAPI без БД: графы районов (`../data/areas/<id>/`, список — `../data/areas.json`), параметры и сценарии читаются один раз при старте. Единственное состояние в памяти — счётчики лимитов и живые метки жителей (`app/signals.py`, 10 минут, до 200). Модель — `app/graph_engine.py` (только stdlib), контракт — `docs/architecture.md` §6.3 и §7, Pydantic-схемы — `app/schemas.py`.

## Команды

```
uv sync                                                  # зависимости (Python ≥ 3.12)
uv run pytest -q                                         # все тесты
uv run python ../scripts/build_graph.py --area pilot     # пересобрать граф (сеть или --offline из scripts/.cache)
uv run python -m app.golden                              # перегенерировать data/fixtures/engine_golden.json
uv run python -m app.golden --check                      # exit 1, если golden устарел (для CI)
uv run uvicorn app.main:app --port 8000                  # API на http://127.0.0.1:8000, OpenAPI — /docs
uv run python scripts/eval_photos.py                     # оценка анализа фото на data/photos (нужен ключ; без ключа — выход 0)
```

`uv run pytest -q` не ходит в сеть: Claude в тестах — мок. `tests/test_photo_live.py` делает один настоящий запрос, только если задан ключ Claude (`ANTHROPIC_API_KEY` или `ARYKNET_ANTHROPIC_API_KEY`), иначе пропускается.

После любого изменения модели или данных: `build_graph` → `app.golden` → `pytest` → `vitest` (frontend).

## Переменные окружения

| Имя | Обязательна | Назначение |
|---|---|---|
| `ARYKNET_DATA_DIR` | нет | путь к папке `data/` (по умолчанию `../data` относительно `backend/`; нужен в Docker) |
| `ARYKNET_DOCS` | нет | `1` (по умолчанию) — отдавать `/docs`, `/redoc`, `/openapi.json`; `0` — отключить (публичный стенд). Другое значение — ошибка при старте |
| `ANTHROPIC_API_KEY` | нет | ключ Claude для `/analyze-photo` (без ключа — `503 photo_ai_unavailable`). Только в окружении backend (`.env`/секреты), никогда в коде и во frontend |
| `ARYKNET_ANTHROPIC_API_KEY` | нет | тот же ключ под другим именем — для сред, которые вырезают `ANTHROPIC_API_KEY` из окружения процессов (например, облачные сессии Claude Code). Читается, только если `ANTHROPIC_API_KEY` пуст или не задан; при обоих побеждает `ANTHROPIC_API_KEY`. Передаётся SDK явно (`api_key=`). Те же правила хранения |
| `ARYKNET_CORS_ORIGINS` | нет | origin фронтенда через запятую, например `https://aryk.example`; пусто — локальные `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:4173`. Этот же список проверяет `Origin` у `/analyze-photo` (403). Только `scheme://host[:port]`: путь, `/` в конце, `*`, логин — ошибка при старте |
| `ARYKNET_PHOTO_DAILY_LIMIT` | нет | сколько запросов к Claude из `/analyze-photo` в сутки UTC на весь процесс; пусто — 200, `0` — выключить. Не целое ≥ 0 — ошибка при старте |
| `ARYKNET_PHOTO_DAILY_PER_IP` | нет | сколько запросов к Claude в сутки UTC с одного клиента (IPv4-адрес или IPv6-сеть /64); пусто — 25, `0` — никому. Не целое ≥ 0 — ошибка при старте |

## API

| Метод | Путь | Ответ |
|---|---|---|
| GET | `/health` | `200 {"status": "ok", "model_version": "1", "area": "pilot", "areas": ["pilot", "almaly"]}` — `area` район по умолчанию, `areas` собранные районы в порядке `data/areas.json` |
| GET | `/graph-state?area=<id>` | `200 {"graph": <areas/<id>/aryk_graph.geojson>, "params": <model_params.json>, "scenarios": <areas/<id>/scenarios.json>}`; без `area` — район по умолчанию; неизвестный район — `422` (`loc: ["query", "area"]`) |
| POST | `/simulate` | тело `{"rain_mm_h": 0..200, "duration_min": 1..1440, "clog": {"<edge_id>": 0..1}, "area": "<id>"}` (`clog` и `area` можно опустить; `area: null` = по умолчанию) → `200`, результат §6.3. Неизвестный район — `422` (`loc: ["body", "area"]`), ребро не из графа выбранного района — `422` (`loc: ["body", "clog", "<edge_id>"]`) |

`area` проверяется по списку загруженных районов (`^[a-z][a-z0-9_]*$`, до 32 символов) и никогда не подставляется в путь файла: файлы районов читаются один раз при старте по id из `data/areas.json`.
| POST | `/analyze-photo` | `multipart/form-data` с фото → `200`, анализ Claude + вердикт сервера (см. ниже) |
| GET | `/signals` | живые метки жителей за 10 минут (клетка ~50 м, вердикт, район, возраст; без фото). Пополняется только `/analyze-photo` с `share=true` и точкой; 403 чужой Origin, 429 больше 12/мин |
| POST | `/chat` | «Спросить ArykNet»: Claude с инструментами над той же моделью (docs/architecture.md §19). 503 без ключа, 429 по лимитам, 502 при ошибке Claude |

Ошибки — формат FastAPI `{"detail": [{"type", "loc", "msg", "input"}]}`, статус `422`: выход за диапазон, лишние поля, неверный тип, `NaN`, неизвестный `edge_id` (`loc: ["body", "clog", "<id>"]`, `msg: "unknown edge id"`). Числа строгие: `rain_mm_h`, `duration_min` и значения `clog` — только JSON-числа (целые допустимы: `35`), `true`/`"30"`/`null` → `422 float_type`. В ответе 422 не больше 10 ошибок; `input` длиннее 100 символов заменяется строкой — началом его JSON-текста с `…`, строковые части `loc` обрезаются до 64 символов.

Тело больше 64 КБ — `413 {"detail": "request body too large"}`: сразу по `Content-Length`, а для chunked-запросов — по реально полученным байтам (ASGI-middleware `BodyLimit`). У `/analyze-photo` свой лимит (8 МиБ фото + 64 КиБ на оболочку формы), см. ниже. Заглушка `/chat` тело не читает и отвечает `501` при любом теле.

CORS: только origin из `ARYKNET_CORS_ORIGINS`, по умолчанию `http://localhost:5173`, `http://127.0.0.1:5173` и `http://localhost:4173` (vite preview для e2e); методы GET/POST, заголовок `Content-Type`, без credentials; браузеру открыт заголовок `Retry-After`. Авторизации нет: учётных записей нет, фото не хранятся.

## POST /analyze-photo

Человек загружает фото арыка; Claude (vision) только **распознаёт** (`is_aryk`, `classes`, `k_clog`, `culvert_narrowed`, `confidence`, `explanation`), **вердикт считает сервер** по правилам из `docs/model_card.md` («Анализ фото»). Код: `app/photo*.py`, `app/multipart_mem.py`.

**Запрос** — `multipart/form-data`, других полей нет (лишнее или повторённое поле → 422):

| Поле | Обязательно | Что |
|---|---|---|
| `photo` | да | файл JPEG, PNG или WebP, не больше 8 МиБ (8 388 608 байт). Формат определяется по байтам, а не по имени и `Content-Type` |
| `consent` | да | строго `true` — пользователь согласился, что фото уйдёт в Claude API (Anthropic) |
| `lat`, `lon` | нет | WGS84, десятичные градусы, оба вместе. Нужны для привязки к арыку пилота |
| `lang` | нет | язык `explanation`: строго `ru` или `kk` (нижний регистр, без пробелов); нет поля — `ru`. Классы, `confidence` и вердикты — коды на любом языке, правила вердикта не зависят от `lang` |
| `share` | нет | `true` — показать метку другим (без фото): с точкой и вердиктом арыка сервер 10 минут держит клетку ~50 м, вердикт, район и время для `GET /signals`; ответ сообщает `shared`. Только `true`/`false` |

**Ответ 200**:

```json
{
  "is_aryk": true,
  "verdict": "clean",
  "verdicts": ["clean"],
  "classes": ["leaves", "litter"],
  "k_clog": 0.6,
  "culvert_narrowed": false,
  "confidence": "high",
  "explanation": "Лоток засыпан листвой и мусором примерно наполовину.",
  "location": {"area": "pilot", "in_area": true, "in_pilot": true, "edge_id": "a_n008_n014_R",
               "street": "Назарбаева", "distance_m": 6.8},
  "model": "claude-opus-5-5",
  "source": "ai"
}
```

- `verdict` ∈ `flooded | repair | clean | ok | not_aryk` — главный (приоритет flooded > repair > clean > ok); `verdicts` — все сработавшие правила в том же порядке (для `ok` — `["ok"]`, для `not_aryk` — `["not_aryk"]`).
- `classes` — подмножество `label_schema.classes` из `data/photos/photos.json`, в его порядке. При `is_aryk: false` сервер ставит `classes: []`, `k_clog: 0`.
- `k_clog` — 0..1, округлён до 0.01; его и подставлять в `/simulate` как `clog[edge_id]`.
- `culvert_narrowed` — поле сверх исходного контракта: признак правила `repair` для `culvert_inlet` (true только вместе с этим классом).
- `shared` — `true`, если метка попала в `GET /signals`.
- `explanation` — 1–2 фразы модели на языке `lang` (по умолчанию по-русски), ≤ 240 символов. Показывать только как текст. Казахский текст носителем не проверялся (см. `docs/model_card.md`).
- `location` — `null`, если координат нет. Ищется ближайший арык среди всех собранных районов: точка внутри рамки района (`meta.frame` графа, допуск 10 м от края — чтобы ось общей улицы, пр. Назарбаева, не была «ничьей») и не дальше 40 м от полилинии арыка. Расстояния сравниваются с точностью 0.1 м; при равенстве выигрывает район, стоящий раньше в `data/areas.json` (пилот). Найден — `area: "<id>"`, `in_area: true`, `edge_id`, `street`, `distance_m`; нет — `{"area": null, "in_area": false, "in_pilot": false, "edge_id": null, "street": null, "distance_m": null}`. **`in_pilot` устарел** (в OpenAPI `deprecated`), означает `area == "pilot"` и будет удалён через один выпуск — новый frontend читает `area`.
- `model` — модель, которая ответила: при отказе Opus и серверном fallback здесь будет другая модель.

**Ошибки** (`{"detail": ...}`; 422 — в формате FastAPI, как у `/simulate`):

| Код | `detail` | Когда |
|---|---|---|
| 403 | `origin_not_allowed` | есть заголовок `Origin`, и он не из списка CORS (`ARYKNET_CORS_ORIGINS`) (защита от CSRF: multipart — «простой» запрос без preflight). Без `Origin` (curl, скрипты) запрос проходит |
| 408 | `upload_timeout` | тело запроса не пришло целиком за 20 с (медленный или зависший клиент). Можно повторить |
| 413 | `photo_too_large` | фото > 8 МиБ или тело > 8 МиБ + 64 КиБ: по `Content-Length` сразу, иначе по реально полученным байтам |
| 415 | `unsupported_image` | не JPEG/PNG/WebP по сигнатуре (MPO — двухкадровый JPEG некоторых телефонов — принимается как JPEG, берётся кадр 0), не декодируется Pillow, больше пикселей, чем допускает формат (JPEG — 40 Мп, PNG — 24 Мп, WebP — 16 Мп: защита от decompression bomb), пустой файл |
| 422 | `[{"loc": ["body", "consent"], ...}]` и др. | нет согласия или не `true`; `lat`/`lon` не число, вне диапазона, `NaN`/`inf`, только одно из двух; `lang` не `ru`/`kk` (`loc: ["body", "lang"]`); `share` не `true`/`false`; нет `photo`; лишнее поле; не multipart |
| 429 | `rate_limited` / `busy` / `daily_limit_reached` | больше 10 запросов в минуту с IP / занято: одновременно читается 8 загрузок или идёт 4 анализа (`Retry-After: 5`) / исчерпан суточный бюджет сервера `ARYKNET_PHOTO_DAILY_LIMIT` или клиента `ARYKNET_PHOTO_DAILY_PER_IP` (код один и тот же). «С IP» везде значит IPv4-адрес или IPv6-сеть /64. Есть `Retry-After` (секунды) |
| 502 | `photo_ai_upstream_error` / `photo_ai_refused` / `photo_ai_bad_output` | ошибка API или сети (любая `anthropic.APIError`, в том числе ответ, который SDK не смог разобрать) / отказ модели (`stop_reason: "refusal"`, в том числе после fallback) / ответ не прошёл схему. Детали — только в логе backend |
| 503 | `photo_privacy_unavailable` | не загрузился детектор лиц или номеров (`app/privacy.py`): фото без размытия не отправляется |
| 503 | `photo_ai_unavailable` | не задан ни `ANTHROPIC_API_KEY`, ни `ARYKNET_ANTHROPIC_API_KEY` (пустые значения считаются незаданными). Фронт показывает ручную оценку |

Порядок проверок: Origin → ключ (503) → лимит IP (429) → слот загрузки (429 `busy`) → чтение формы за 20 с (408/413/422) → параллельность анализов (429 `busy`) → изображение и размытие лиц и номеров (415/503) → суточные бюджеты сервера и клиента (429) → Claude (502). Бюджет тратят только запросы, дошедшие до Claude.

**Приватность.** Фото читается из потока запроса в память (без временных файлов Starlette), перекодируется в JPEG без EXIF/GPS/ICC (с учётом ориентации), уменьшается до 1568 px по длинной стороне; в Claude уходит только эта копия. На диск и в лог фото и ответ модели не попадают (в лог — статус, модель, токены, `request_id`). Подробно — `docs/SECURITY.md`.

**Claude.** `claude-opus-5-5`, официальный SDK `anthropic` (`client.beta.messages.create`), адаптивное thinking, `effort: low`, `output_config.format` (JSON-схема) + повторная проверка Pydantic, проверка `stop_reason == "refusal"`, серверный fallback `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`). Таймаут 30 с на попытку, до 2 повторов SDK, не больше 40 с на весь вызов (фронт ждёт 45 с). Лимиты живут в памяти процесса: запускайте один worker uvicorn.

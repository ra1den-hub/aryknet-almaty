# ArykNet Almaty — архитектура (этап 1)

Источник правды по технике для Мику, Рин, Фурины, Эмилии, Резе, Рокси. Отступления — только через отчёт Рэй.
Статус: этап 1 (3 дня, конкурс). Этап 2 (YOLO, Claude-чат) — только места в интерфейсе и эндпоинты-заглушки.

## 1. Цель и рамки

Сайт показывает арычную сеть района Алматы и моделирует, где в ливень затопит улицы из-за засоров и слабой конструкции. Сценарий для жюри: «отметил засор на арыке — увидел, какую улицу ниже по склону зальёт и что с этим делать».

| В этапе 1 | Не в этапе 1 |
|---|---|
| Граф арыков из OSM + детерминированные допущения | Распознавание засора по фото (YOLO) |
| Стационарная гидрологическая модель (математика, **не ИИ**) | Чат с Claude (tool use) |
| Карта, выбор дождя, засоры кликом, зоны, рекомендации | Аккаунты, БД, хранение фото |
| Движок на Python и на TS с кросс-проверкой | Публичный деплой (только с разрешения пользователя) |

Нефункциональные: демо работает **без backend и без интернета** (кроме подложки), пересчёт < 50 мс, LCP < 2.5 с, русский интерфейс (заготовка kk), телефон и десктоп.

## 2. Стек

| Слой | Выбор | Почему | Отвергнуто |
|---|---|---|---|
| Данные | Python-скрипт (PEP 723, `httpx`, stdlib-геометрия) → JSON в `data/` | одна команда, без тяжёлых гео-зависимостей | geopandas/shapely/osmnx — лишний вес для сетки из ~50 узлов |
| Движок | один алгоритм в двух реализациях: `graph_engine.py` и `frontend/src/engine/` | браузер считает мгновенно и офлайн; Python нужен этапу 2 (инструменты Claude) | только backend — демо зависит от сервера; WASM/Pyodide — мегабайты ради 100 строк арифметики |
| Frontend | React + TypeScript + Vite + MapLibre GL | открытый стек, без ключей карт | Leaflet (слабее на векторных слоях и анимации), Next.js (SSR не нужен) |
| Backend | FastAPI + pydantic, uv, без БД | состояния нет, запрос = чистая функция | Django, любая БД, Redis |
| Тесты | pytest, vitest, Playwright | | |
| Запуск | docker compose (два сервиса) | одна команда для жюри | Kubernetes, отдельные сервисы очередей |

Версии — последние стабильные на момент установки; lock-файлы (`uv.lock`, `package-lock.json`) коммитятся.

## 3. Схема системы

```mermaid
flowchart LR
  subgraph build["Сборка данных (офлайн, одна команда)"]
    OSM[Overpass maps.mail.ru] --> BG[scripts/build_graph.py]
    DEM[OpenTopoData srtm30m] --> BG
    P[data/model_params.json] --> BG
    BG --> G[data/aryk_graph.geojson]
    BG --> S[data/streets.geojson]
  end
  subgraph fe["Браузер"]
    UI[React UI] --> TS[TS-движок src/engine]
    TS --> MAP[MapLibre: арыки, потоки, зоны]
    TILES[(CARTO Dark Matter, растр)] -. опционально .-> MAP
  end
  subgraph be["Backend :8000"]
    API[FastAPI] --> PY[graph_engine.py]
    API -. этап 2 .-> YOLO[YOLO]
    API -. этап 2 .-> CL[Claude API, tool use]
  end
  G --> TS
  G --> PY
  P --> TS
  P --> PY
  S --> MAP
  PY --> GOLD[data/fixtures/engine_golden.json] --> VT[vitest: сверка TS с Python]
  UI -. этап 2: фото, чат .-> API
```

Ключевой принцип: **вся топология считается один раз при сборке графа**. Движки не знают про геометрию, высоты и Маннинга — они получают готовые направления, порядок обхода, пропускные способности и получателя поверхностного стока. Это главный способ не допустить расхождения Python и TS.

## 4. Структура репозитория

```
aryknet-almaty/
  README.md  LICENSE  .env.example  docker-compose.yml  DESIGN.md
  scripts/
    build_graph.py          # Overpass + высоты → data/aryk_graph.geojson, data/streets.geojson
    .cache/                 # сырые ответы (в .gitignore)
  data/
    model_params.json       # параметры модели (читают Python и TS)
    areas.json              # рамки pilot / strict
    aryk_graph.geojson              # граф: узлы, арыки, улицы (вход движков)
    streets.geojson         # линии улиц и река для офлайн-подложки
    scenarios.json          # демо-сценарии (пресеты UI, golden, e2e)
    fixtures/toy_aryk_graph.geojson       # ручной граф из 6 узлов для юнит-тестов
    fixtures/engine_golden.json   # эталон: вход + выход Python-движка
  backend/
    pyproject.toml  uv.lock  Dockerfile
    app/main.py             # FastAPI, CORS, маршруты (без логики)
    app/schemas.py          # pydantic-модели контракта
    app/graph_engine.py     # simulate(), recommend(), run()
    app/golden.py           # генерация engine_golden.json
    tests/test_graph_flow.py  tests/test_api.py
  frontend/
    package.json  vite.config.ts  Dockerfile
    src/engine/             # types.ts, simulate.ts, recommend.ts — чистый TS, без React/DOM
    src/engine/__tests__/   # vitest, включая сверку с golden
    src/map/                # MapLibre: стиль, слои, маркеры
    src/components/         # панель, шторка, легенда, заглушки этапа 2
    src/state/              # useReducer: дождь, длительность, засоры, выбранный объект
    src/i18n/ru.json  kk.json
    e2e/                    # Playwright (зона Эмилии)
  docs/
    architecture.md  DATA_SOURCES.md  model_card.md
```

Зоны файлов: Мику — `scripts/`, `data/`, `backend/`, `docs/DATA_SOURCES.md`, `docs/model_card.md`; Рин — `frontend/` кроме `e2e/`; Эмилия — `frontend/e2e/`; Фурина — `DESIGN.md`; Рокси — `docker-compose.yml`, `*/Dockerfile`, CI; Рэй — `README.md`.

Данные во frontend: **Vite-алиас `@data` → `../data`** (`server.fs.allow: ['..']`, импорт JSON). Копия в `public/` отвергнута: второй экземпляр источника правды. Следствие: контекст docker-сборки frontend — корень проекта.

## 5. Данные

### 5.1 Район (`data/areas.json`)

| Область | Юг | Север (outlet) | Запад | Восток |
|---|---|---|---|---|
| `pilot` (по умолчанию) | ул. Сатпаева | ул. Кабанбай батыра | пр. Назарбаева | пр. Достык |
| `strict` (рамка пользователя) | ул. Сатпаева | пр. Абая | пр. Назарбаева | пр. Достык |

`pilot` bbox ≈ lat 43.2383–43.2518, lon 76.9455–76.9585 (оси граничных улиц + запас ~40 м). `strict` — углы 43.24256,76.94832 / 43.24313,76.95692 / 43.23871,76.94882 / 43.23937,76.95738 с тем же запасом. `strict` — один квартал по вертикали, каскад в нём не виден, поэтому по умолчанию `pilot`. Состав улиц берётся из OSM, а не из списка в коде.

### 5.2 Сборка графа (`scripts/build_graph.py --area pilot|strict [--offline]`)

Детерминированно, без случайности; сырые ответы кэшируются в `scripts/.cache/`, `--offline` собирает из кэша.

1. **Overpass** (`https://maps.mail.ru/osm/tools/overpass/api/interpreter`): `highway` ∈ primary, secondary, tertiary, residential, unclassified, pedestrian **с именем**; `waterway` ∈ ditch, drain, canal. Река Малая Алматинка (`waterway=river/stream`) в граф не входит, только в `streets.geojson` для отображения. Имена: `name:ru` → `name_ru` (запасной `name`), `name` → `name_kk`.
2. **Узлы** = перекрёстки именованных улиц внутри рамки. Точки излома остаются в геометрии рёбер, узлами не становятся (меньше плоских участков и ложных ям). Узлы ближе `node_merge_m` (25 м) сливаются в один — так схлопываются двойные проезжие части. Хвосты улиц, уходящие за рамку, отбрасываются. ID `n001…` по сортировке (lat, lon).
3. **Высоты**: OpenTopoData `srtm30m` (до 100 точек в запросе, пауза 1 с — лимиты сверить с документацией сервиса). Обработка: МНК-плоскость по всем узлам; `elev = plane + residual_weight·(raw − plane)`; затем priority-flood от outlet-узлов: яма глубиной меньше `pit_min_depth_m` заполняется (+1 см на шаг, чтобы не было плоскостей), более глубокая остаётся низиной. При недоступности сервиса — синтетическая плоскость с уклоном `fallback_slope` юг→север, `meta.elevation_source = "synthetic"` (низин при этом нет).
4. **Порядок** `order`: сортировка по (elev убыв., lat возр., lon возр., id). Все рёбра направлены от меньшего `order` к большему ⇒ граф гарантированно ацикличен.
5. **Outlet**: узлы на северной граничной улице области; `outlet_capacity_lps` из параметров; `surface_to = null`.
6. **Поверхностный получатель** `surface_to`: сосед по улице со строго меньшей высотой и наибольшим уклоном (ничья — сосед с меньшим `order`). Нет такого и не outlet ⇒ `is_sink = true`.
7. **Водосбор** `catchment_m2`: площадь рамки × `catchment_share`, распределённая между узлами пропорционально полусумме длин примыкающих уличных рёбер; зажим `[min_m2, max_m2]`, при нулевой длине — `default_m2` (14000). Сумма площадей = площадь района: дождь не теряется и не выдумывается. Вороной отвергнут — та же точность допущения при большем коде.
8. **Арыки**: на каждый уличный сегмент между соседними узлами — рёбра по сторонам улицы, направление по `order`.

| Свойство | Правило (допущение, помечается `source: "generated"`) |
|---|---|
| Число сторон | primary/secondary/tertiary — обе; residential/unclassified — одна (`right`); pedestrian — нет арыка (разрыв: только поверхностный сток) |
| `width_class` | primary/secondary → wide, tertiary → medium, residential/unclassified → narrow |
| `type` | `pipe` — ребро приходит в узел, где его пересекает другая улица класса primary/secondary (труба под проезжей частью); иначе `concreted` для primary; иначе `open` |
| `base_capacity_lps` | Маннинг для прямоугольного лотка: `Q = (1/n)·b·h·R^(2/3)·√S·1000`, `R = b·h/(b+2h)`, `S = max(slope, min_slope)`; для `pipe` — `min(Q, pipe_capacity_lps[width_class])` |
| `k_clog` | 0 для всех (засоры задаёт сценарий или пользователь) |
| OSM-арык | линия `waterway` ближе `osm_snap_m` (20 м) к сегменту, угол < 30°, покрывает ≥ 50 % длины ⇒ ребро этой стороны получает `source: "osm"`, геометрию OSM, ширину из тега `width` (≤0.35 narrow, ≤0.5 medium, иначе wide), `tunnel=*` ⇒ `pipe`; создаёт ребро и там, где правило дало бы разрыв |

Геометрия сгенерированного арыка — осевая линия, смещённая на `side_offset_m` (7 м); `left/right` — относительно направления `from → to`.

9. **Самопроверка** в конце скрипта (падает с ошибкой): все рёбра идут по возрастанию `order`; есть ≥ 1 outlet; у каждого узла либо `surface_to`, либо `is_sink`, либо `is_outlet`; печать сводки (узлы, рёбра, доля OSM, число низин).

### 5.3 `data/aryk_graph.geojson`

Формат — GeoJSON FeatureCollection (как требует бриф пользователя; открывается в QGIS/geojson.io). Тип объекта — в `properties.kind`. Метаданные — в foreign member `meta`. Движки при загрузке индексируют фичи по `kind` и `id`; порядок фич стабильный (узлы по `order`, затем арыки и улицы по `id`).

```jsonc
{
  "type": "FeatureCollection",
  "meta": { "area": "pilot", "bbox": [w, s, e, n], "area_m2": 0, "osm_base": "…",
            "elevation_source": "srtm30m|synthetic", "params_version": "1" },
  "features": [
    { "type": "Feature", "geometry": { "type": "Point", "coordinates": [lon, lat] },
      "properties": { "kind": "node", "id": "n012", "elev_m": 0, "order": 11,
        "label": "Абая × Кунаева", "streets": ["Абая", "Кунаева"],
        "catchment_m2": 0, "is_outlet": false, "outlet_capacity_lps": 0,
        "is_sink": false, "surface_to": "n018" } },
    { "type": "Feature", "geometry": { "type": "LineString", "coordinates": [[lon, lat], …] },
      "properties": { "kind": "aryk", "id": "a_n012_n018_L", "from": "n012", "to": "n018",
        "street": "Кунаева", "street_kk": "…", "side": "left", "width_class": "medium",
        "type": "open|pipe|concreted", "base_capacity_lps": 0, "k_clog": 0,
        "source": "osm|generated", "length_m": 0, "slope": 0 } },
    { "type": "Feature", "geometry": { "type": "LineString", "coordinates": [[lon, lat], …] },
      "properties": { "kind": "street", "id": "s_n012_n018", "a": "n012", "b": "n018",
        "name": "Кунаева", "highway": "tertiary", "length_m": 0 } }
  ]
}
```

Без меток времени сборки — повторный запуск из кэша даёт побайтно тот же файл. `streets.geojson` — все линии улиц рамки (включая безымянные проезды) и река, свойство `kind: street|river`.

### 5.4 `data/model_params.json`

```jsonc
{
  "version": "1",
  "runtime": {                       // читают оба движка
    "rain_presets_mm_h": [10, 35, 60], "default_rain_mm_h": 35, "default_duration_min": 30,
    "runoff_coeff": 0.75, "inlet_fraction": 0.4,
    "zone_min_volume_m3": 10, "zone_levels_m3": [50, 200],
    "street_flow_min_lps": 20,
    "recommend": { "min_contribution_m3": 1, "min_contribution_share": 0.05, "top_overloaded": 3 }
  },
  "build": {                         // читает только build_graph.py
    "catchment": { "share": 1.0, "default_m2": 14000, "min_m2": 4000, "max_m2": 40000 },
    "manning": { "n": { "open": 0.020, "concreted": 0.015, "pipe": 0.013 },
                 "width_m": { "narrow": 0.3, "medium": 0.4, "wide": 0.6 },
                 "depth_m": { "narrow": 0.25, "medium": 0.3, "wide": 0.4 }, "min_slope": 0.003 },
    "pipe_capacity_lps": { "narrow": 120, "medium": 250, "wide": 500 },
    "outlet_capacity_lps": 400,
    "elevation": { "residual_weight": 0.5, "pit_min_depth_m": 0.5, "fallback_slope": 0.02 },
    "geometry": { "node_merge_m": 25, "side_offset_m": 7, "osm_snap_m": 20 }
  }
}
```

Числа — стартовые. Мику калибрует их под поведение из §6.4 и описывает калибровку в `docs/model_card.md` как допущение, а не как измерение. Изменение `build.*` требует пересборки графа и golden.

### 5.5 `data/scenarios.json`

`[{ "id": "clean_10", "title_key": "scenario.clean_10", "rain_mm_h": 10, "duration_min": 30, "clog": {} }, …]` — минимум четыре: `clean_10`, `clean_35`, `clog_south_35` (один южный арык, `k_clog = 0.9`; ребро выбирает Мику после калибровки), `clean_60`. Одни и те же сценарии — кнопки в UI, golden, e2e.

## 6. Модель

### 6.1 Алгоритм `simulate(graph, params, input)`

Вход: `rain_mm_h` (R), `duration_min` (T), `clog: {edge_id: k}` (перекрывает `k_clog` ребра). Единицы — л/с. Узлы обходятся по возрастанию `order`, исходящие арыки узла — по возрастанию `id` (порядок суммирования фиксирован).

```
для узла v по order:
  q_local  = R · catchment_m2 · runoff_coeff / 3600
  aryk     = q_local + aryk_in[v] + INLET · surf_in[v]
  c_e      = base_capacity_lps · (1 − k_e)            для каждого исходящего арыка e
  cap      = Σ c_e + (outlet_capacity_lps, если is_outlet)
  carried  = min(aryk, cap)
  flow_e   = carried · c_e / cap                      (cap = 0 ⇒ всё 0); aryk_in[to] += flow_e
  to_collector[v] = carried · outlet_capacity_lps / cap   (только outlet)
  spill    = aryk − carried
  surf_out = spill + (1 − INLET) · surf_in[v]
  если surface_to: surf_in[surface_to] += surf_out
  иначе:           ponded[v] = surf_out                (низина или outlet)
```

Объём: `volume_m3 = ponded_lps · T · 60 / 1000`. Зона подтопления — узел с `volume_m3 ≥ zone_min_volume_m3`; `level` 1/2/3 по `zone_levels_m3`; `kind`: `sink` (низина) или `outlet` (перегруз коллектора на нижней границе). Объёмы ниже порога в список зон не входят, но входят в `totals.ponded_m3`.

Инварианты (тесты обоих движков):
- сохранение: `Σ q_local = Σ to_collector + Σ ponded`, |ошибка| ≤ 1e-6 л/с;
- `0 ≤ flow_e ≤ c_e`; все величины ≥ 0;
- детерминизм: два прогона дают идентичный результат; движок не округляет (округляет только UI).

Честное ограничение: на северной границе модель обрезана, вода там условно «скапливается». В UI зона `kind: outlet` подписывается как перегруз коллектора на выходе из района, а не как лужа. Поток по улице (`surface_links`, от `street_flow_min_lps`) рисуется всегда — каскад виден, даже если SRTM не дал внутренних низин.

### 6.2 Рекомендации `recommend(graph, params, input, result)` — вывод модели, не ИИ

1. Прогон `clean`: тот же дождь, `k = 0` для всех рёбер. Если засоров в сценарии нет — это тот же результат.
2. Для каждой зоны сценария: `volume_clean_m3` — объём в том же узле при чистой сети.
   - `< zone_min_volume_m3` ⇒ `action: "clean"` («Почистить»). Вкладчики: для каждого ребра с `k > 0` — прогон с обнулением только его засора; `reduces_m3 = V − V_без_засора`; в список попадают рёбра с вкладом ≥ `min_contribution_m3` и ≥ `min_contribution_share·V`, по убыванию.
   - иначе ⇒ `action: "rebuild"` («Перестроить»), плюс `clean_reduces_m3 = V − volume_clean_m3`. Слабые места: в прогоне `clean` среди предков зоны (обратный обход по арыкам и поверхностным связям с ненулевым потоком) берутся узлы со `spill > 0`; их исходящие арыки, отсортированные по `spill` узла, — `overloaded_edges` (топ `top_overloaded`); узлы со `spill > 0` без исходящих арыков — `gap_nodes` («проложить арык»).
3. Движок возвращает данные и ключи, тексты — в i18n frontend. Стоимость: 2 + (число засорённых рёбер) прогонов, для сети района — миллисекунды.

### 6.3 Формат результата (един для TS-движка и `POST /simulate`)

```jsonc
{
  "model_version": "1",
  "input": { "rain_mm_h": 35, "duration_min": 30, "clog": { "a_n003_n009_L": 0.9 } },
  "edges": { "a_n003_n009_L": { "flow_lps": 0, "capacity_lps": 0, "load": 0, "k_clog": 0.9 } },
  "nodes": { "n003": { "q_local_lps": 0, "aryk_in_lps": 0, "surface_in_lps": 0, "spill_lps": 0,
                       "surface_out_lps": 0, "ponded_lps": 0, "to_collector_lps": 0 } },
  "surface_links": [{ "from": "n003", "to": "n009", "street_id": "s_n003_n009", "flow_lps": 0 }],
  "zones": [{ "node_id": "n021", "lon": 0, "lat": 0, "label": "Абая × Кунаева",
              "kind": "sink|outlet", "inflow_lps": 0, "volume_m3": 0, "level": 2 }],
  "totals": { "runoff_m3": 0, "to_collector_m3": 0, "ponded_m3": 0, "balance_error_lps": 0 },
  "recommendations": [{ "node_id": "n021", "action": "clean|rebuild", "volume_m3": 0,
                        "volume_clean_m3": 0, "clean_reduces_m3": 0,
                        "clean_edges": [{ "edge_id": "…", "reduces_m3": 0 }],
                        "overloaded_edges": [{ "edge_id": "…", "load": 1, "spill_lps": 0 }],
                        "gap_nodes": ["n014"] }]
}
```

`capacity_lps` = C_real; `load = flow/capacity` (при `capacity = 0`: 1, если у узла `spill > 0`, иначе 0). `surface_links` — только с `flow_lps > 0`, отсортированы по `from`. `zones` — по убыванию объёма, затем по `node_id`.

### 6.4 Ожидаемое поведение (обязательные тесты на `pilot`)

| Сценарий | Ожидание |
|---|---|
| `clean_10` | 0 зон |
| `clean_35` | 0 зон (допустимо ≤ 1 зона уровня 1 — зафиксировать в model_card) |
| `clog_south_35` | ниже засорённого ребра появляется поток по улице и зона, которой нет в `clean_35`; рекомендация `clean` указывает на это ребро |
| `clean_60` | ≥ 2 зон; для них рекомендация `rebuild` с непустым `overloaded_edges` или `gap_nodes` |

### 6.5 Кросс-проверка Python ↔ TS

`cd backend && uv run python -m app.golden` пишет `data/fixtures/engine_golden.json`: `[{ "graph": "toy|pilot", "input": {…}, "output": {…} }]` — все сценарии из `scenarios.json` плюс 3–4 на `toy_aryk_graph.geojson` (включая узел без исходящих арыков, `k = 1`, outlet с перегрузом). vitest прогоняет TS-движок по тем же входам и сравнивает числа с допуском `1e-6` абсолютный + `1e-9` относительный, структуры — точно. pytest проверяет, что закоммиченный golden совпадает со свежим расчётом (защита от забытой перегенерации).

Порядок после любого изменения модели или данных: `build_graph` → `app.golden` → pytest → vitest.

## 7. Backend API (порт 8000)

| Метод | Путь | Назначение | Этап |
|---|---|---|---|
| GET | `/health` | `{ "status": "ok", "model_version", "area" }` | 1 |
| GET | `/graph-state` | `{ graph, params, scenarios }` из `data/` | 1 |
| POST | `/simulate` | расчёт, ответ по §6.3 | 1 |
| POST | `/analyze-photo` | 501 `{ "detail": "TODO этап 2: YOLO → k_clog", "stage": 2 }` | 2 |
| POST | `/chat` | 501 `{ "detail": "TODO этап 2: Claude tool use", "stage": 2 }` | 2 |

`POST /simulate`: `{ "rain_mm_h": 0..200, "duration_min": 1..1440, "clog": { "<edge_id>": 0..1 } }`; неизвестный `edge_id`, лишние поля или выход за диапазон — 422. Ошибки — стандартный формат FastAPI `{ "detail": … }`. Авторизации нет: данных пользователей нет, расчёт — чистая функция. Сервер без состояния; граф и параметры читаются один раз при старте.

Правила: в `main.py` только маршруты и валидация, логика — в `graph_engine.py`. CORS — только `http://localhost:5173`, `http://127.0.0.1:5173`; методы GET/POST; без credentials. Заглушки этапа 2 **не читают тело запроса** и ничего не сохраняют. Сайт этапа 1 backend не вызывает; адрес для этапа 2 — `VITE_API_URL`.

Контракт существует в двух местах (`schemas.py` и `engine/types.ts`); связывают их этот документ и golden-тест. Генерация типов из OpenAPI — после конкурса.

## 8. Frontend (порт 5173)

- **Поток данных**: `state` (дождь, длительность, засоры) → `useMemo(run(graph, params, input))` → слои карты и панель. Никакого глобального стора, никаких запросов к серверу.
- **Движок** `src/engine/` — чистые функции `simulate`, `recommend`, `run`; не импортирует React, DOM и MapLibre. Бизнес-логики в компонентах нет.
- **Карта**: собственный стиль MapLibre всегда локальный — тёмный фон + `streets.geojson` + граф; он не требует сети, спрайтов и glyphs. Подложка CARTO Dark Matter подключается растровым слоем **под** ним как улучшение (атрибуция «© OpenStreetMap contributors © CARTO»); при загруженной подложке локальные линии улиц приглушаются, при ошибке тайлов ничего не ломается. Замена стиля целиком (OpenFreeMap vector) отвергнута: два стиля, зависимость от glyphs, сложный откат.
- **Слои**: арыки (цвет по `load`, пунктир для `pipe`, отдельный знак засора), потоки по улицам (толщина по `flow_lps`, анимация по бюджету Фурины), зоны (круг по `level`), outlet-узлы. Подписи объёмов и названия перекрёстков — **HTML-маркеры**, символьные слои не используются.
- **Взаимодействие**: пресеты дождя 10/35/60 и длительность; кнопки сценариев; клик по арыку → карточка (улица, тип, ширина, источник `osm|generated`, пропускная способность) и ползунок засора — ручной аналог фото из этапа 2; клик по зоне → рекомендация и подсветка рёбер-виновников; сброс.
- **Заглушки этапа 2**: кнопка «Сфотографировать арык» и панель «Спросить ArykNet» с пометкой «этап 2», без сетевых вызовов.
- **Честность в UI**: постоянная строка «Модель, а не прогноз» со ссылкой на model_card; у сгенерированных арыков видна пометка «допущение».
- **i18n**: все строки в `src/i18n/ru.json`, `kk.json` — заготовка с теми же ключами; названия улиц — `name_ru` / `name_kk` из данных.
- **Шрифт**: Golos Text через `@fontsource` (локально). **Адаптив**: ≥ 900 px — боковая панель; меньше — шторка снизу, карта на весь экран. Доступность: управление с клавиатуры, контраст AA, `prefers-reduced-motion` отключает анимацию потоков.
- **Бюджеты**: `run()` < 50 мс, JS ≤ ~350 кБ gzip (основной вес — MapLibre), LCP < 2.5 с.

Токены дизайна — в `DESIGN.md` Фурины и CSS-переменных; Рин не вводит цвета вне токенов.

## 9. Где ИИ, а где нет

| Часть | Что это | Этап |
|---|---|---|
| Сеть арыков | данные OSM + детерминированные правила-допущения | 1 |
| Расчёт потоков и зон | графовая гидрологическая модель, арифметика | 1 |
| Рекомендации «почистить / перестроить» | сравнение прогонов модели, не ИИ | 1 |
| Оценка засора по фото | YOLO (компьютерное зрение): класс засора → `k_clog` | 2 |
| Ассистент | Claude API, tool use: `set_clog`, `run_simulation`, `get_flood_zones`; инструменты исполняет backend тем же `graph_engine.py`, сервер без состояния (клиент передаёт текущие засоры) | 2 |

Этика: дисклеймер точности везде, где показан результат; этап 2 — блюр лиц и номеров до любой обработки, фото не хранятся без согласия, ключ Claude только в `.env` на backend, ИИ не подменяет числа модели — он лишь вызывает её.

## 10. Безопасность

Поверхность этапа 1 мала: статический сайт и API без состояния. Требования для Резе: секретов в коде и в клиентском бандле нет (`VITE_*` — только адрес API); `.env` в `.gitignore`; CORS по списку из §7; строгая валидация `/simulate` (диапазоны, число ключей `clog` ≤ числа рёбер); заглушки не принимают файлы; контейнеры не от root; внешние адреса во frontend — только тайлы CARTO. Для этапа 2 заранее: лимит размера и типа загрузки, rate limit на `/chat` и `/analyze-photo`, защита от prompt injection через текст пользователя (инструменты меняют только параметры сценария).

## 11. Запуск

```
uv run scripts/build_graph.py --area pilot           # пересобрать граф (нужна сеть либо --offline)
cd backend && uv sync && uv run python -m app.golden # эталон
cd backend && uv run pytest
cd backend && uv run uvicorn app.main:app --port 8000
cd frontend && npm ci && npm run dev                 # http://localhost:5173
cd frontend && npm test && npm run e2e
docker compose up --build                            # frontend :5173, backend :8000
```

`aryk_graph.geojson`, `streets.geojson` и golden коммитятся: сайт и тесты работают без доступа к Overpass. Окружение одно — локальное; публикация (статический хостинг frontend) — отдельное решение пользователя.

## 12. Этапы и задачи

| # | Этап | Задача | Кто | Зависит от | Зона файлов | Готово, когда |
|---|---|---|---|---|---|---|
| 1 | Срез | `model_params.json`, `areas.json`, `toy_aryk_graph.geojson`, Python-движок, тесты инвариантов на toy, первый golden | Мику | — | `data/`, `backend/` | pytest зелёный, golden на toy есть |
| 2 | Срез | TS-движок + vitest по golden (toy) | Рин | 1 | `frontend/src/engine/` | vitest зелёный |
| 3 | Срез | `DESIGN.md`: концепция, токены, состояния слоёв, шторка, бюджет анимаций | Фурина | — | `DESIGN.md` | токены и макеты экранов описаны |
| 4 | Данные | `build_graph.py`, `aryk_graph.geojson`, `streets.geojson`, `DATA_SOURCES.md` | Мику | 1 | `scripts/`, `data/`, `docs/` | самопроверка скрипта проходит, сводка в отчёте |
| 5 | Данные | калибровка, `scenarios.json`, тесты §6.4, golden на pilot, `model_card.md` | Мику | 4 | `data/`, `backend/`, `docs/` | четыре сценария ведут себя по §6.4 |
| 6 | Сайт | каркас, карта с локальным стилем и подложкой, панель, i18n | Рин | 3 (с toy — после 2) | `frontend/` | карта района открывается офлайн |
| 7 | Сайт | сценарии, засоры, зоны, рекомендации, заглушки этапа 2, адаптив | Рин | 5, 6 | `frontend/` | сценарий жюри проходит вручную |
| 8 | API | FastAPI: маршруты, схемы, CORS, `test_api.py` | Мику | 5 | `backend/` | контракт §7 покрыт тестами |
| 9 | Проверка | Playwright: сценарий жюри, офлайн-подложка, телефон; регрессия после исправлений | Эмилия | 7, 8 | `frontend/e2e/` | вердикт |
| 10 | Проверка | секреты, CORS, заглушки загрузки, бандл | Резе | 8 | — (отчёт) | находки закрыты |
| 11 | Запуск | Dockerfile ×2, `docker-compose.yml`, CI (pytest + vitest + сборка) по желанию | Рокси | 7, 8 | compose, Dockerfile, CI | `docker compose up` поднимает оба сервиса |
| 12 | Итог | `README.md`, визуальное ревью Фурины, приёмка | Рэй, Фурина | 9–11 | `README.md` | критерии приёмки закрыты |

Параллельно: 1 ∥ 3; 2 ∥ 4; 6 ∥ 5; 8 ∥ 7; 10 ∥ 11. Критический путь: 1 → 4 → 5 → 7 → 9.

Сценарий жюри для e2e: открыть сайт → «10 мм/ч» — зон нет → «35 мм/ч» — зон нет → сценарий «Засор на юге» (или клик по арыку и ползунок 90 %) — поток по улице и зона ниже → клик по зоне — «Почистить» с подсветкой ребра → «60 мм/ч» — зоны «Перестроить» → заглушки этапа 2 видны и не делают запросов.

## 13. Риски

| Риск | Вер. | Влияние | Смягчение | Кто |
|---|---|---|---|---|
| Overpass или OpenTopoData недоступны | средняя | сборка графа стоит | кэш сырых ответов, `--offline`, готовые данные в git, синтетический уклон с пометкой в `meta` | Мику |
| Шум SRTM в застройке (целые метры, крыши) | высокая | ложные низины или их отсутствие | смешивание с плоскостью, заполнение мелких ям, параметры в одном файле; низины не выдумываем — при их отсутствии зоны на нижней границе, каскад виден по потокам улиц | Мику |
| Калибровка не даёт поведения §6.4 | средняя | демо неубедительно | рычаги: `pipe_capacity_lps`, `outlet_capacity_lps`, `catchment.share`, глубины лотков; калибровка описана как допущение | Мику |
| Рассинхрон Python и TS | средняя | разные числа на сайте и в API | топология только в `aryk_graph.geojson`, фиксированный порядок обхода, golden в обе стороны, тест на свежесть golden | Мику, Рин |
| Двойные проезжие части и мелкие сегменты в OSM | высокая | лишние узлы, разорванные арыки | слияние узлов в радиусе 25 м, самопроверка графа, ручной просмотр сводки | Мику |
| Нет интернета на демо | средняя | пустая карта | локальный стиль — основа, подложка — улучшение; шрифт и данные в бандле; HTML-подписи | Рин |
| Условия CARTO (некоммерческое использование, атрибуция) | низкая | претензия к подложке | атрибуция в UI; подложка отключается одной константой | Рин, Рэй |
| Жюри воспримет модель как прогноз или как ИИ | средняя | претензия к честности | §9 в README и model_card, пометки «допущение» и «модель» в UI | Рэй, Фурина |
| Обрезка модели на северной границе | высокая | зоны у края выглядят странно | `kind: outlet` с отдельной подписью, описание в model_card | Мику, Рин |
| Преждевременная сложность (БД, очереди, стор, WASM) | низкая | потеря дня | не строим: всё состояние в браузере, сервер — чистая функция | Кагуя |
| AGPL-3.0 и данные ODbL | низкая | лицензионная неточность | атрибуция OSM в UI и `DATA_SOURCES.md`; SRTM — общественное достояние | Мику |

## 14. Допущения

- Район стекает на север; коллектор принимает воду только на северной граничной улице.
- Арык есть вдоль каждой именованной улицы (число сторон — по классу); фактическое наличие подтверждают только рёбра `source: "osm"`.
- Режим стационарный: пиковая интенсивность держится всю длительность; ёмкость самих арыков и время добегания не учитываются.
- Один получатель поверхностного стока на узел; доля перехвата решётками `inlet_fraction` одинакова для всех узлов.
- После конкурса: реальные обследования арыков вместо правил, нестационарная модель, генерация типов из OpenAPI.

## 15. Решения Рэй после ревью (2026-12-06)

- Граф хранится в `data/aryk_graph.geojson` (требование брифа), структура — §5.3.
- Подложка: решение §8 (локальный стиль всегда основной + растр CARTO Dark Matter как улучшение) приоритетнее варианта OpenFreeMap из `DESIGN.md`; рецепт приглушения из `DESIGN.md` применяется к растру (raster-brightness/saturation/contrast).
- `clean_35`: цель — 0 зон; допустимо ≤ 1 зоны уровня 1 с записью в model_card.
- Проект пока живёт подпапкой репозитория студии и переносится в отдельный репозиторий (`git subtree split --prefix=aryknet-almaty`, история сохраняется); CI — `aryknet-almaty/.github/workflows/ci.yml`, после выноса это корень репозитория.
- Поля из `DESIGN.md` (`demo.clogSegmentId` → `scenarios.json`, `q_surface` → `surface_links[].flow_lps`, `Q_ref`) согласуются с контрактом §6.3; источник правды — этот документ.

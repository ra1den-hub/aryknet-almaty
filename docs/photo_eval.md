# Оценка анализа фото (Claude vision) на ручной разметке

Прогон: 2026-12-07 12:36 UTC, `backend/scripts/eval_photos.py`, модель запроса `claude-opus-5-5` (ответили: `claude-opus-5-5`), effort `low`.
Разметка `data/photos/photos.json` — глазомерная оценка человека, а не измерение. Фото всего 9: это проверка здравого смысла, а не статистически значимая оценка.

## Итог

| Метрика | Значение |
|---|---|
| Ответов без ошибки | 9 из 9 |
| `is_aryk` = true (все фото — арыки) | 1.00 |
| MAE `k_clog` (фото с оценкой, n = 7) | 0.18 |
| Классы: micro precision / recall | 0.57 / 0.95 |
| Совпадение главного вердикта | 7 из 9 (0.78) |

## Классы

| Класс | TP | FP | FN | Precision | Recall |
|---|---|---|---|---|---|
| `leaves` | 3 | 4 | 0 | 0.43 | 1.00 |
| `litter` | 2 | 3 | 0 | 0.40 | 1.00 |
| `silt_water` | 3 | 3 | 0 | 0.50 | 1.00 |
| `snow_ice` | 3 | 0 | 0 | 1.00 | 1.00 |
| `construction` | 3 | 1 | 0 | 0.75 | 1.00 |
| `broken_lining` | 2 | 3 | 0 | 0.40 | 1.00 |
| `culvert_inlet` | 4 | 2 | 0 | 0.67 | 1.00 |
| `overflow` | 1 | 0 | 1 | 1.00 | 0.50 |

## По фото

| Фото | Разметка: классы | ИИ: классы | k_clog разметка / ИИ | Вердикт по разметке | Вердикт ИИ | Уверенность |
|---|---|---|---|---|---|---|
| p01 | silt_water, leaves, litter, construction, broken_lining | leaves, litter, silt_water, construction, broken_lining | 0.50 / 0.30 | repair | repair | high |
| p02 | construction, broken_lining, silt_water | leaves, silt_water, construction, broken_lining, culvert_inlet | — / 0.60 | repair | repair | medium |
| p03 | litter, leaves, culvert_inlet | leaves, litter, broken_lining, culvert_inlet | 0.65 / 0.35 | clean / repair * | repair | high |
| p04 | overflow, culvert_inlet | litter, silt_water, culvert_inlet | 0.20 / 0.20 | flooded | ok | medium |
| p05 | leaves | leaves, litter, broken_lining | 0.50 / 0.25 | clean | repair | medium |
| p06 | overflow, construction, silt_water | leaves, litter, silt_water, construction, broken_lining, overflow | — / 0.50 | flooded | flooded | medium |
| p07 | snow_ice | leaves, snow_ice, culvert_inlet | 0.85 / 0.75 | clean | clean | high |
| p08 | snow_ice, culvert_inlet | leaves, silt_water, snow_ice, construction, culvert_inlet | 0.90 / 0.60 | clean / repair * | repair | medium |
| p09 | snow_ice, culvert_inlet | silt_water, snow_ice, culvert_inlet | 0.70 / 0.60 | clean / repair * | clean | medium |

\* В разметке нет признака «вход в трубу явно сужен», поэтому для таких фото засчитывается любой из двух вердиктов.

Объяснения модели (`explanation`) в отчёт не включены: их можно посмотреть, повторив прогон.

## Сравнение effort (тот же день, те же 9 фото)

| effort | MAE `k_clog` | Классы precision / recall | Вердикт |
|---|---|---|---|
| `low` (по умолчанию в сервере) | 0.18 | 0.57 / 0.95 | 7 из 9 |
| `medium` | 0.19 | 0.64 / 0.95 | 7 из 9 |

`medium` реже добавляет лишние классы, но вердикты те же, поэтому сервер остаётся на `low`. Оба прогона ошибаются на одних и тех же фото:
- p04: модель не видит `overflow`, поэтому вердикт `ok` вместо `flooded`;
- p05: модель добавляет `broken_lining`, поэтому вердикт `repair` вместо `clean`.

Модель склонна ставить лишние классы (recall высокий, precision низкий) и занижать `k_clog` на сильных засорах (p03, p08).

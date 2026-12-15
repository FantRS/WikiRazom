# Навантажувальний тест WikiRazom

- Запуск: 2026-12-15T12:40:13.419Z
- Режим: embedded
- Ціль: локальний тимчасовий сервер
- Команда: `npm run loadtest -- --users 500 --agents 40 --duration 40 --ramp 25`
- Середовище: win32, Node v26.12.1, ядер: 12
- Набір даних: users 500, groups 10, spaces 20, pages 3000, revisions 3764, agents 40, comments 2000, proposals 300, attachments 150, auditRows 50000
- Примітка: Клієнт і сервер працюють в одному процесі Node: CPU і затримки включають роботу клієнта. Для чистих чисел запускайте сервер окремо і використовуйте --external.
- Примітка: Фонові воркери (вебхуки, розсилка дайджесту) не запущені; пул з'єднань openDb не експортується, тому черга до пулу оцінюється за викликами в роботі (нижня межа).
- Примітка: MCP-помилки інструментів позначено статусом 422 (HTTP 200 з isError або JSON-RPC error).

## 500 користувачів + 40 агентів

Користувачі: 500, агенти: 40, множник паузи: 1, розгін: 25 с, вимірювання: 44.4 с, віртуальних користувачів з помилкою входу: 0.

**Вердикт SLO: FAIL**

| Перевірка | Ціль | Факт | Результат |
| --- | --- | --- | --- |
| читання p95 | < 150 мс | 1240.4 мс | FAIL |
| читання p99 | < 400 мс | 1880.8 мс | FAIL |
| запис p95 | < 300 мс | 2120.04 мс | FAIL |
| пошук p95 | < 300 мс | 2507.97 мс | FAIL |
| частка помилок | < 0,1% (409 не враховано) | 0.000% | PASS |
| event loop p99 | < 50 мс | 88.8 мс | FAIL |

Усього запитів: 14838, RPS: 334.57, p50 616.5 мс, p95 1637.88 мс, p99 2404.85 мс, max 3704.94 мс, помилок: 0 (0.000%), 409: 2. Вхід: 500 входів, p95 100.01 мс, помилок 0.

### Ендпоінти (за p95, спадно)

| Ендпоінт | Тип | Кількість | RPS | p50 | p90 | p95 | p99 | max | Помилки | Середній розмір, КБ |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| POST /api/pages/:id/attachments | write | 143 | 3.22 | 1382.56 | 2205.16 | 2559.34 | 3214.87 | 3668.11 | 0 | 0.37 |
| GET /api/search | search | 1450 | 32.69 | 1010.45 | 1950.54 | 2523.93 | 3304.84 | 3704.94 | 0 | 5.35 |
| POST /api/pages | write | 165 | 3.72 | 1250.09 | 2113.96 | 2481.08 | 2773.76 | 2884.99 | 0 | 8.06 |
| MCP list_proposals | read | 38 | 0.86 | 913.63 | 1715.95 | 2450.19 | 2678.81 | 2678.81 | 0 | 16.06 |
| MCP search | search | 208 | 4.69 | 1147.71 | 2127.87 | 2356.98 | 3042.1 | 3648.23 | 0 | 3.63 |
| PATCH /api/pages/:id | write | 317 | 7.15 | 1227.19 | 1919.11 | 2230.07 | 2932.77 | 3266.8 | 0 (409×2) | 20.22 |
| MCP get_page_tree | read | 62 | 1.4 | 1036.04 | 1669.3 | 2144.81 | 3156.7 | 3156.7 | 0 | 14.32 |
| MCP propose_new_page | write | 31 | 0.7 | 904.42 | 1511.81 | 1912.38 | 2644.64 | 2644.64 | 0 | 0.2 |
| GET /api/pages/:id/diff | read | 44 | 0.99 | 579.33 | 1167.31 | 1736.65 | 1874.67 | 1874.67 | 0 | 23.84 |
| GET /api/proposals | read | 593 | 13.37 | 550.43 | 1188.22 | 1719.46 | 2473.36 | 2911.75 | 0 | 30.4 |
| GET /api/stale | read | 593 | 13.37 | 546.59 | 1211.51 | 1622.08 | 2168.98 | 2691.06 | 0 | 10.01 |
| MCP propose_edit | write | 39 | 0.88 | 1037.51 | 1530.88 | 1616.17 | 1886.38 | 1886.38 | 0 | 0.26 |
| MCP add_comment | write | 78 | 1.76 | 844.2 | 1432.52 | 1606.58 | 2266.07 | 2266.07 | 0 | 0.2 |
| POST /api/spaces/:id/diagrams | write | 256 | 5.77 | 822.79 | 1374.28 | 1598.51 | 2424.83 | 3175.51 | 0 | 0.23 |
| MCP read_page | read | 234 | 5.28 | 676.03 | 1166.15 | 1497.13 | 2084.59 | 2604.69 | 0 | 19.51 |
| POST /api/pages/:id/comments | write | 339 | 7.64 | 743.08 | 1235.83 | 1494.16 | 2205.8 | 2688.97 | 0 | 0.35 |
| GET /api/pages/:id | read | 2607 | 58.78 | 659.5 | 1103.94 | 1320.28 | 1893.67 | 2457.25 | 0 | 20.42 |
| MCP whoami | read | 33 | 0.74 | 532.88 | 1104.84 | 1252.06 | 1990.69 | 1990.69 | 0 | 0.88 |
| GET /api/pages/:id/comments | read | 2290 | 51.63 | 556.25 | 978.67 | 1201.25 | 1804.43 | 2417.18 | 0 | 0.3 |
| GET /api/pages/:id/revisions | read | 145 | 3.27 | 595.5 | 1001.24 | 1158.52 | 1921.56 | 2072.62 | 0 | 0.37 |
| GET /api/pages/:id/attachments | read | 2290 | 51.63 | 507.99 | 880.92 | 1093.7 | 1623.94 | 2145.64 | 0 | 0.03 |
| GET /api/spaces/:id/tree | read | 2290 | 51.63 | 483.13 | 824.83 | 999.65 | 1474.81 | 2068.94 | 0 | 39.2 |
| GET /api/spaces | read | 593 | 13.37 | 484.74 | 792.91 | 922.73 | 1542.71 | 1701.87 | 0 | 3.36 |

### Сервер і пул з'єднань

- Затримка event loop (мс): середня 20.9, p50 15.8, p99 88.8, max 181.
- Процес: CPU середнє 177.4% від одного ядра; RSS на початку 1096.9 МБ, в кінці 1437.6 МБ, макс. 1490.6 МБ.
- Виклики БД через обгортку: 78217, час (мс) p50 92.5, p95 244.76, p99 391.07, max 759.2. Одночасно в роботі (пік): 551 при пулі 30; нижня межа черги до пулу (пік): 521.
- PostgreSQL: з'єднань (пік) 31, активних (пік) 10, idle in transaction (пік) 6.

### pg_stat_statements: найбільше сумарного часу

| Викликів | Середній, мс | Макс., мс | Сумарно, мс | Запит |
| ---: | ---: | ---: | ---: | --- |
| 793 | 15.3 | 68.5 | 12122 | `SELECT p.id, ts_rank(p.search_tsv, (SELECT to_tsquery($5, $4))) AS body_rank, p.updated_at, count(*) OVER () AS total FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.deleted_at IS NULL AND s.archived_at IS NULL A` |
| 567 | 16.3 | 51.9 | 9249 | `SELECT p.id, ts_rank(p.search_tsv, (SELECT to_tsquery($7, $6))) AS body_rank, p.updated_at, count(*) OVER () AS total FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.deleted_at IS NULL AND s.archived_at IS NULL A` |
| 626 | 13.9 | 39 | 8682 | `WITH RECURSIVE ranked AS ( SELECT g.resource_type, g.resource_id, g.principal_type, g.principal_id, CASE g.level WHEN $11 THEN $12 WHEN $13 THEN $14 WHEN $15 THEN $16 WHEN $17 THEN $18 WHEN $19 THEN $20 ELSE $21 END AS r` |
| 143 | 28.7 | 270.9 | 4104 | `LOCK TABLE attachment_blobs IN SHARE ROW EXCLUSIVE MODE` |
| 631 | 3 | 5.9 | 1867 | `SELECT pr.id, pr.kind, pr.space_id, pr.page_id, pr.parent_id, pr.base_version, pr.title, pr.rationale, pr.status, pr.author_type, pr.author_id, COALESCE(u.name, ag.name, $2) AS author_name, pr.reviewed_by, pr.reviewed_at` |
| 593 | 3 | 47.4 | 1780 | `SELECT p.id, p.space_id, p.parent_id, p.title, p.status, p.version, p.owner_id, p.review_interval_days, p.verified_at, p.verified_by, p.updated_at, s.key AS space_key, u.name AS owner_name FROM pages p JOIN spaces s ON s` |
| 916 | 1.1 | 16.7 | 978 | `SELECT EXISTS (SELECT $4 FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.deleted_at IS NULL AND s.archived_at IS NULL AND p.id = ANY($1::text[]) AND ((p.search_tsv @@ (SELECT to_tsquery($5, $2))) OR (p.search_tsv` |
| 832 | 1.2 | 3.4 | 969 | `SELECT p.id, p.space_id, s.key AS space_key, p.title, p.icon, p.status, p.review_interval_days, p.verified_at, p.tags, (((p.search_tsv @@ (SELECT to_tsquery($7, $2))) OR (p.search_tsv @@ (SELECT to_tsquery($8, $3))))) AS` |
| 1370 | 0.6 | 95.5 | 829 | `SELECT id, content_md FROM pages WHERE id = ANY($1::text[])` |
| 257 | 3.1 | 98.6 | 799 | `SELECT id, title, content_md, tags FROM pages WHERE id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED` |
| 254 | 3 | 37.4 | 755 | `UPDATE pages p SET search_stems = u.s, title_stems = u.t, search_indexed_at = p.updated_at FROM (SELECT unnest($1::text[]) AS id, unnest($2::text[]) AS s, unnest($3::text[]) AS t) u WHERE p.id = u.id` |
| 2701 | 0.3 | 0.6 | 741 | `SELECT p.id, p.space_id, p.parent_id, p.title, p.icon, p.status, p.position, p.review_interval_days, p.verified_at, p.updated_at, s.key AS space_key FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.space_id = $1 A` |

### Часовий ряд (кожна 5-та секунда)

| с | RPS | p95, мс | CPU % | RSS МБ | EL p99 | EL max | pg active | pg idle-tx | БД у роботі | черга пулу |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 243 | 171.74 | 267.2 | 1096.9 | 41.4 | 52.4 | 0 | 2 | 50 | 20 |
| 6 | 273 | 1361.27 | 198.9 | 1305.6 | 94.4 | 94.4 | 1 | 0 | 285 | 255 |
| 11 | 431 | 1243.29 | 155.1 | 1450.5 | 40.4 | 67 | 0 | 1 | 225 | 195 |
| 16 | 291 | 2524.41 | 155.3 | 1420.1 | 94 | 94 | 0 | 3 | 551 | 521 |
| 21 | 428 | 782.45 | 210.2 | 1434.6 | 72.5 | 72.5 | 0 | 3 | 138 | 108 |
| 26 | 453 | 958.22 | 167.7 | 1364.9 | 47.9 | 47.9 | 1 | 4 | 242 | 212 |
| 31 | 294 | 1057.63 | 174.7 | 1389.4 | 134.5 | 134.5 | 1 | 5 | 224 | 194 |
| 37 | 261 | 1844.57 | 211.9 | 1490.6 | 79.8 | 79.8 | 1 | 3 | 269 | 239 |
| 42 | 0 | — | 0 | 1437.6 | 26.3 | 41.4 | 0 | 0 | 1 | 0 |

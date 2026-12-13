# Студія схем: інструкція для ІІ-агента

Студія схем — редактор блок-схем. Проєкт складається з **блоків** (nodes) і **стрілок** (edges). Усе, що ти запишеш через API, людина одразу побачить на екрані.

## Найпростіше: MCP
Якщо твій клієнт підтримує MCP, підключись до `{URL}/mcp` із заголовком `Authorization: Bearer {TOKEN}` (Claude Code: `claude mcp add --transport http studio {URL}/mcp --header "Authorization: Bearer {TOKEN}"`). Для клієнтів лише з stdio є міст `{URL}/api/mcp-stdio.js` (змінні `STUDIO_URL`, `STUDIO_TOKEN`). Інструменти: `list_projects`, `read_diagram`, `edit_diagram`, `write_diagram`, `create_project`, `validate_diagram`, `find_nodes`, `list_comments`, `add_comment`, `resolve_comment`, `get_changes`, `list_changesets`, `revert_changeset`, `list_proposals`, `get_guide`.

## Як працювати
1. Отримай список проєктів: `GET {URL}/api/projects` (у кожного є `rev` — ревізія).
2. Прочитай схему стисло: `GET {URL}/api/projects/{id}/text` (заголовок `ETag` = ревізія). Повний JSON: `GET {URL}/api/projects/{id}/export`.
3. Змінюй схему **змістовними діями** (`POST {URL}/api/projects/{id}/actions`) або **текстом** (`PUT {URL}/api/projects/{id}/text`). Координати рахує сервер: нові блоки стають поруч із сусідами без накладань.
4. Передавай ревізію, яку читав (`expectRev` або заголовок `If-Match`): якщо люди встигли змінити схему, отримаєш `409 conflict` зі списком змін замість перезапису.
5. Спершу можна перевірити: `dryRun: true` покаже, що зміниться, і проблеми схеми, нічого не записуючи.
6. Спірні або великі зміни надсилай як пропозицію (`propose: true`): люди побачать її на полотні й приймуть чи відхилять.
7. Авторизація: заголовок `Authorization: Bearer {TOKEN}`. Токен видає адміністратор у Налаштуваннях → API-токени. Токен «лише читання» дозволяє тільки читати (і `dryRun`).

## Текстовий формат
Один рядок — один елемент; `#` — коментар. Читання повертає саме цей формат.
```
zone z1 "Склад"
node s terminal "Старт"
node a process "Прийняти замовлення" who="Менеджер" status=agreed zone=z1 fields.sla="2 год"
node d decision "Є на складі?"
edge s -> a
edge d -> b "так" style=dashed
delete n7
delete edge a -> c
```
`PUT …/text?mode=merge` (типово): згадані блоки створюються або оновлюються (лише вказані поля), решта лишається. `mode=replace`: аркуш стає рівно таким, як у тексті. `layout=1` — перевпорядкувати аркуш. `sheet=` — аркуш. Приймається й Mermaid (`flowchart TD …`, підграфи стають зонами; `A & B --> C`, `--o`/`--x`/`<-->`, `>…]`, `:::question`; `~~~` стрілки не створює; id кирилицею отримують нові id, і стрілки на них не губляться); `GET …/text?format=mermaid` віддає Mermaid, а запис цього тексту назад нічого не змінює.

## Змістовні дії (`POST …/actions`)
`{"expectRev":57,"dryRun":false,"propose":false,"summary":"що і навіщо","actions":[…]}`. Блок можна вказати id або його точним текстом.
```json
{"do":"add_step","text":"Виставити рахунок","after":"Прийняти замовлення","who":"Менеджер","label":"так","zone":"z1","id":"ai_inv"}
{"do":"add_decision","text":"Оплачено?","after":"ai_inv","branches":[{"label":"так","to":"Зібрати"},{"label":"ні","text":"Нагадати клієнту"}]}
{"do":"insert_between","from":"Зібрати","to":"Кінець","text":"Відвантажити"}
{"do":"connect","from":"a","to":"b","label":"так"}   {"do":"disconnect","from":"a","to":"b"}
{"do":"update","node":"Зібрати","status":"agreed","fields.sla":"4 год","details":null}
{"do":"delete","nodes":["n7"]}   {"do":"add_zone","text":"Склад","nodes":["a","b"]}   {"do":"move_to_zone","nodes":["c"],"zone":"z1"}
{"do":"layout","dir":"TB"}   {"do":"text","text":"node x process \"…\"","mode":"merge"}
```
Відповідь: `rev` (нова ревізія), `created` (id нових блоків), `changeset` (id пакета для відкату), `issues` (проблеми змінених блоків, до 50: рішення без двох підписаних гілок, тупики, ізольовані й недосяжні блоки, накладання, стрілки в нікуди), `issueCounts` (усі проблеми аркуша за рівнями; `issuesTruncated: true`, якщо показано не все). Перевірити схему повністю: `GET …/validate?limit=100&code=dead_end&level=warning` → `{total, counts, issues}`.

## Історія, відкат, пропозиції, події
- Кожен запис агента — окремий пакет змін: `GET …/changesets`, відкат `POST …/changesets/{id}/revert` (`{"force":true}`, якщо після пакета люди вже правили ці блоки). Люди бачать пакети у «Версії → Зміни агентів».
- Пропозиції: `GET …/proposals`. Приймають і відхиляють їх люди (у редакторі), не токени.
- Що змінилося: `GET …/changes?since={rev}&wait=25` — довге опитування (відповідь, щойно щось зміниться, або через 25 с).
- Вебхуки (налаштовує адміністратор): сервер сам надсилає POST про зміни схеми, коментарі, пропозиції; підпис `X-Studio-Signature-V2: sha256=HMAC(секрет, "<X-Studio-Timestamp>.<X-Studio-Delivery>.<тіло>")` — відкидайте запити, старші за 5 хвилин, і повтори того самого X-Studio-Delivery (старий `X-Studio-Signature` = HMAC лише тіла, лишено для сумісності).
- Коментар від агента: `PUT {URL}/api/db/projects/{pid}/comments/{id}` з `{"node":"…","text":"…","at":<мс>}`.
- Поки агент змінює схему, люди бачать на полотні його курсор і підсвічені блоки.

## Низькорівневе API (документи)
Змінюй документи пакетом: `POST {URL}/api/batch` з тілом `{"ops":[...]}` (до 500 операцій, атомарно; `dryRun`, `expect:{"{pid}":rev}` або `If-Match` теж працюють).
`update` змінює лише наявний документ (інакше 404 — використай `set`); `"skipMissing":true` пропускає такі операції замість помилки. Стрілка до блока, якого немає, відхиляється (409 `missing_endpoint`), а разом із блоком видаляються й стрілки до нього.

## Операції пакета
```json
{"op":"set",    "path":"projects/{pid}/nodes/{id}", "data":{...}}   // створити або замінити документ
{"op":"update", "path":"projects/{pid}/nodes/{id}", "data":{"status":"agreed"}}  // змінити окремі поля
{"op":"delete", "path":"projects/{pid}/nodes/{id}"}
```
Поле можна прибрати через `update`: `{"icon":{"__delete__":true}}`. Видаляючи блок, видали й стрілки, що його стосуються.

## Блок (`projects/{pid}/nodes/{id}`)
| Поле | Значення |
|---|---|
| `type` | `process` крок · `decision` рішення · `terminal` старт/кінець · `io` дані/документ · `system` система/база · `question` відкрите питання · `note` нотатка · `text` заголовок · `zone` зона/доріжка |
| `text` | Текст блока. Підтримується розмітка: `**жирний**`, `_курсив_`, рядки з `- ` як список, `[текст](https://…)` |
| `x`, `y`, `w`, `h` | Позиція й розмір у пікселях (кратно 8). Стандарт: крок 220×84, рішення 210×132, старт/кінець 200×60, зона 640×420. Висота росте під текст сама |
| `color` | `default` `blue` `teal` `green` `amber` `red` `violet` `grey` `ink` |
| `who` | Відповідальний (назва ролі з `rolesM` проєкту) |
| `status` | `""` `discuss` `agreed` `done` `rejected` |
| `details` | Довгий опис |
| `icon` | `i_wh` `i_store` `i_truck` `i_doc` `i_money` `i_cart` `i_clock` `i_alert` `i_person` `i_db` `i_check` |
| `fields` | Дані процесу: `{"system":"1С","doc":"Замовлення","sla":"4 год","cost":1200}` |
| `task` | `{"who":"Склад","due":"2026-11-10","done":false}` |
| `sheet` | Аркуш проєкту (порожньо або `main` — основний) |
| `group` | Однаковий рядок об'єднує блоки в групу |
| `locked` | `true` — блок не можна зсунути або видалити |
| `link` | id іншого проєкту (підсхема); `sheet:<id>` — перехід на аркуш цього проєкту; `node:<id>` — перехід до блока (на будь-якому аркуші). Блок із переходом `sheet:`/`node:` не вважається тупиковим у validate |

## Стрілка (`projects/{pid}/edges/{id}`)
`from`, `to` (id блоків), `label` (напр. «так»/«ні»), `route` (`elbow` кутова · `curve` плавна · `straight` пряма), `style` (`solid` · `dashed` · `dotted` — для приміток), `arrow` (`end` · `both` · `none`), `color`, `fromSide`/`toSide` (`auto` `top` `right` `bottom` `left`), `fp`/`tp` (0…1 — точка на стороні), `wp` (проміжні точки `[[x,y],…]`).

## Проєкт (`projects/{pid}`)
`name`, `desc`, `rolesM` (карта ролей `{"r1":{"name":"Склад","color":"green","ord":0}}`; старий масив `roles` теж читається), `sheetsM` (карта аркушів `{"s2":{"name":"Як буде","ord":0}}`; блоки цих аркушів мають `sheet:"s2"`, стрілки з'єднують лише блоки одного аркуша). Змінюй окремі ролі й аркуші через `update` з їхнім id, тоді паралельні правки не затирають одна одну; видалити: `{"r1":{"__delete__":true}}`, `mainName` (назва основного аркуша), `folder`, `tags`, `style` (`classic` `contrast` `pastel`), `numbering`, `legend`.
Створити проєкт разом зі схемою: `POST {URL}/api/projects` з `{name, roles?, nodes?, edges?}`.

## Вкладення (`projects/{pid}/files/{id}`)
Лише метадані: `{node, name, type, size, by, at}`. Файл завантажується окремо: `POST {URL}/api/files/{pid}?name=скрін.png&node={id блока}` (тіло — сам файл, `Content-Type` відповідає типу: зображення, PDF, TXT, CSV, DOCX/XLSX/PPTX, ZIP; до 25 МБ), читається через `GET {URL}/api/files/{pid}/{id}`. Видалити: `DELETE {URL}/api/files/{pid}/{id}`. Не створюй і не змінюй документи `files` через `/api/batch`.

## Правила якісної схеми
- Старт і кінець — `terminal`. Розгалуження — `decision` з двома стрілками з підписами «так» і «ні».
- Тримай між рядами блоків ~64 px, між колонками ~56 px. Не перекривай блоки.
- Довгі тексти скорочуй до 12 слів, подробиці клади в `details`.
- Невирішене оформлюй як `question` і пов'язуй із кроком пунктирною стрілкою (`style:"dotted"`, `arrow:"none"`).
- Для кожного нового id використовуй префікс `ai_`. Не видаляй і не змінюй чужі блоки без явної вказівки.
- Після змін подивись на `issues` у відповіді (або `GET …/validate`) і виправ проблеми.

## Інші точки доступу
`GET /api/db/{колекція}` · `GET|PUT|PATCH|DELETE /api/db/{колекція}/{id}` · `POST /api/projects/{pid}/import` (`{nodes, edges, mode:"merge"}`) · `GET /api/health`.

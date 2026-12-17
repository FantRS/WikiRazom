# Рішення, які чекають на власника продукту

Рій агентів (2026-10-20) знайшов ці проблеми, але не виправляв їх: кожна потребує продуктового або експлуатаційного рішення. Формат: проблема, суть, чому не виправлено автоматично.

## Оновлення 16.12.2026

Нижче збережено початкові спостереження. Пункт 2 закрито для нових і замінених ключів. Старі ключі потребують узгодженої ротації з одержувачами. Для пункту 5 сервер уже перевіряє content.exportEnabled на маршруті експорту простору. Пункт 16 має ліміт 16 мережевих доставок на процес. Для пунктів 18–20 заблоковано закриття під час імпорту та заміну активного сеансу, Escape в непорожньому полі питання знімає фокус.

Пункт 13 закрито для нового заповнення та перебудови індексу. Раніше накопичені слова залишаються до перебудови. Перед показом підказок пошук перевіряє доступні живі сторінки.

Пункт 30 перевіряється для наведення у світлій і темній темах через node web/scripts/contrast.mjs.

## 1. Stale-page list and count load every overdue page in the wiki

Файл: `server/src/services.ts`

Needs a stored due-date column maintained at every write site (schema migration) plus an access-aware count strategy. The overdue predicate is not indexable as written, and the cost was not measured. Too broad for this pass; needs a design decision on the migration.

## 2. Webhook signing secrets are stored in plaintext

Файл: `server/src/services.ts`

Product and operations decision, not a code-only fix. Encrypting with the settings key changes restore behaviour: backups exclude settings.key, so webhooks would stop signing after a restore on a host without that key. It also needs a one-time migration of existing rows. Left for a decision on key handling.

## 3. list_proposals scans the whole table when most rows are not visible

Файл: `server/src/services.ts`

The suggested per-call row cap is the wrong fix: countProposals shares visibleProposalRows and would silently undercount, and pageOfRows sets X-Next-Cursor only on a full page, so a short capped page would look like the end of the list. A real fix needs visibility pushed into SQL, which is a design change. Severity is low and the exhaust-the-rows behaviour is deliberate and tested (dbperf-queries). Note: countProposals (called on every sidebar navigation) is the larger hot path.

## 4. Saving a page with about 850 KB or more of distinct tokens fails with a 500

Файл: `server/src/services.ts`

The verifier's own check shows dropping pages_fts is incomplete: the generated search_tsv column has the same 1 MB tsvector limit, so the backfill would fail at startup. A full fix needs a migration that drops pages_fts and changes the generated column, plus a write-path size cap that returns 413/422. The cap's value and message are a product decision. Left for that decision.

## 5. Space export builds one unbounded JSON document on the event loop

Файл: `server/src/services.ts`

Streaming, pagination, size caps and an export concurrency cap change the response format and limits, so this needs a design decision. The verifier rated it low and did not measure it. Aside, not part of this item: content.exportEnabled (settings/registry.ts) is never read by server code, so that admin toggle has no effect.

## 6. Failed-login lockout is keyed only by email and blocks the correct password

Файл: `server/src/routes/auth.ts`

Not changed. The lock refusing the correct password is asserted on purpose by server/test/http.test.ts (blocks after 10 failures, even with the right password) and by server/test/adversarial-http.test.ts (11th attempt returns 429). It is also the same design as the studio app. Relaxing it (a per-IP or per-email split, or progressive delay) is a product and security-policy decision, and it would also need proxy config for a usable client IP. No test was changed.

## 7. Every page create invalidates the space's ACL cache, forcing a reload of that space (item 1b)

Файл: `server/src/discovery.ts`

Not changed. Making the ACL cache incremental on insert means changing the cache contract and triggers in permissions.ts and schema.sql (acl_pages_ins), which is the security-critical engine behind every permission check. The per-space granularity is deliberate, and the invalidation is needed for correctness because a new page must appear in the cached page list and chain walk. The cost is confined to one space's row reload: measured about 100 ms for the first read after an insert into a 4,000-row space on PGlite, and other spaces stay warm. Discovery's own readable sets are keyed per space, so an insert rebuilds only that space there too. Needs an engineering decision on the cache design; the reported 40-agent scenario is real but limited to one space's rebuild per write.

## 8. Studio requests bypass agent concurrency and expensive-request limits (3)

Файл: `server/src/studio.ts`

Needs a product decision, so not implemented. The wiki limiters (InFlightLimiter and TokenBuckets) are built in buildApp (http.ts:101-102). Studio long-polls can hold a request up to 25 s: REST changes?wait (app.js:624) and MCP get_changes wait_seconds, which only shows in the JSON body. Counting them against the agent slot cap would make an agent watching several projects get 429 on its own edits. Decisions needed first: are long-polls exempt (MCP needs body inspection), is the key the token or the agent, and does the expensive bucket apply to studio edits. Limiter instances would be passed into createStudio rather than imported from http.ts, which would be circular.

## 9. Studio runs with full env and prints a setup token (8)

Файл: `server/src/studio.ts`

The path half of this report is fixed under item 4. The env allowlist needs a decision and is not implemented: createApp's env (studio/app.js:52) is used for config, but studio modules also read process.env directly (lib/diagram.js:46, lib/files.js:7), so narrowing the object at studio.ts:134 would not keep DATABASE_URL out of the process and could drop config the studio reads. The setup-code print is documented intent (studio/README.md:22), so it is kept. No change for that part.

## 10. Section ids change when a duplicate heading is inserted (stale-id write)

Файл: `server/src/content/markdown-scan.ts`

Not fixed in code: the correct fix changes the agent-facing reference contract, so it needs a product decision. Reproduced with the real functions: md '## Нотатки / A / ## Нотатки / B'; insertSection before нотатки-0 with the same heading; replaceSectionBody(md, 'нотатки-1', ...) then replaces A (the first section), not B. The suggested text check does NOT catch this case: both headings read 'Нотатки', so an expected-heading-text guard passes and writes to the wrong section. Options: (a) an outline fingerprint (hash of the heading sequence) returned by get_outline and every write response, passed to replace_section/delete_section/anchored inserts, and rejected on mismatch (required vs optional is a compatibility call; without the new fingerprint returned from writes, multi-step edits break); (b) refuse creating a same-slug heading through MCP, which blocks legitimate repeats such as 'Кроки' under different parents; (c) content-addressed ids for duplicates, which changes the id format used by tests and agents. Anchored inserts (insert_section and the insert_* block tools with anchor) have the same stale-id exposure and need the same decision. describeChange in sections.ts also maps changes by id, so its 'змінено розділи' summary can name the wrong section after a shift (cosmetic).

## 11. Require SETTINGS_ENCRYPTION_KEY when several instances are configured

Файл: `server/src/settings/store.ts`

Needs a deployment decision. The process cannot tell how many instances share the database. The fail-closed guard above covers the failure case instead.

## 12. Log-and-skip dictionary errors inside the boot backfill transaction

Файл: `server/src/search/text.ts`

Not applied. The backfill writes stems and dictionary counts in one transaction and never revisits rows with non-NULL stems, so a silent skip would drop the counts permanently and hide future dictionary errors. With the length cap the known failure is gone, so the transaction was left as designed. Reconsider only if another persistent dictionary error is found.

## 13. Backfill does not filter soft-deleted pages (store.ts backfillSearchIndex)

Файл: `server/src/search/text.ts`

Not changed. Soft-deleted pages still get stems and dictionary counts from the backfill, while indexBatch and the sweep skip them. Filtering them out would change which words the typo dictionary suggests, and that is a product/data-semantics call. The length cap already removes the boot failure for these rows too.

## 14. Small saves queue FIFO behind large table saves: separate lane for small documents

Файл: `server/src/workers/worker-pool.ts`

Needs a product and capacity decision: a second pool or a priority lane takes worker count away from the existing lane, or needs a size-based scheduler. The queue wait deadline above removes the minutes-long stall, so small saves now fail fast with 503 instead of waiting. Not implemented.

## 15. Table-heavy pages exceed the 5 s markdown task timeout: raise the timeout or lower CANONICAL_MAX_CHARS

Файл: `server/src/workers/worker-pool.ts`

A performance tradeoff for the owner. The verifier measured a 32 KB row-dense table at about 7.3 s against the 5 s timeout. Raising the timeout lengthens the stall a runaway task causes before its worker is killed. Lowering the 32 KB cutoff changes the stored form of large pages (they keep the cheap canonicalisation only, which can produce noisier diffs). Also, the comment in server/src/markdown.ts:15-18 (16 KB about 2 s, 50 KB about 17 s) was not reproduced by the verifier (wide-cell 16 KB about 0.2 s, 50 KB about 0.5 s; row-dense 24 KB about 3.9 s). I did not re-measure, and I did not edit markdown.ts, which is outside my primary scope. That comment may be stale and should be re-measured by its owner.

## 16. Webhook dispatcher has no cap on concurrent deliveries

Файл: `server/src/webhooks.ts`

The problem is real, but the fix needs a product decision, so I made no code change. Facts: Node 25.2.1 globalAgent has maxSockets=Infinity and keepAlive=true, and server/src has no Agent or concurrency cap on the dispatcher path. Concurrency is not literally unbounded: poll starts at most batchSize (200) events per 2 s tick, and each event finishes within about 71 s (4 attempts x 10 s timeout plus 31 s of pauses), so claimed events are bounded at roughly 100/s x 71 s = 7,100. The unbounded part is sockets. A blackholed hook gets up to 4 attempts per event, so its socket concurrency is about 40 x events/s: about 1,200 at 30 events/s and about 4,000 at the 100/s start ceiling. Why the obvious caps are not drop-in: (1) A global cap C on concurrent sends starves healthy hooks. The dead hook's demand is about 40 x rate, so with C=32 it gets about 3.2 attempts/s, the queue grows by about 117/s, and healthy sends wait behind dead-hook sends in FIFO outbox order for the whole outage. (2) Capping claimed events counts events sleeping in retry pauses, so a healthy hook's delivery holds a slot for up to 71 s and healthy throughput falls to about cap/71 per second. (3) A per-endpoint breaker that consumes an attempt while open cuts a dead endpoint's event lifetime from about 71 s to about 31 s, so outages longer than about 30 s drop more events than today. (4) A breaker that defers without consuming an attempt bounds sockets, but events never expire, so the outbox backlog grows during a long outage and the delivery guarantee changes. (5) A dedicated http.Agent with maxSockets: if the 10 s timer covers queue wait, a burst that queues past 10 s times out and burns attempts; if the timer starts at socket assignment, a dead endpoint's queue grows without bound. Decision needed: keep today's behavior (bounded lifetime, unbounded sockets), or add a per-webhook socket cap K (around 64 suggested) where attempts above K fail fast and consume an attempt, which bounds sockets and affects only overflow, or add a breaker that accepts the outage-tolerance trade-off above.

## 17. Спільне дерево простору — виправлено 17.12.2026

SpaceProvider завантажує дерево для бічного меню, огляду простору та карток підсторінок. Локальні зміни оновлюють ревізію, повернення до вкладки повторно перевіряє дані. Після помилки дерево приховано до успішного запиту. Поки вкладка залишається активною, зміни інших користувачів можуть відображатися із затримкою. Перевірки є в check-browser.py і web-tree-semantics.test.ts.

Початкова оцінка

Файл: `web/src/components/childpages.tsx`

Not changed, because the only request-free source is a freshness trade-off that needs a product decision. Reading children from SpaceContext.treeCache would show the sidebar's snapshot. The sidebar's PageTree refetches only on treeRev bumps and on remount, not on in-space navigation (PageTree deps [spaceId, treeRev]; PageTree is keyed by space.id and mounted only when space is set). Pages created by colleagues after the last sidebar load would then be missing from child cards until a reload, whereas today every page view shows them. treeCache is also empty on cold load (PageTree mounts only after getSpace resolves, which happens after the page loads), so a fallback fetch would still be needed. The verifier's cost concern is also mitigated: GET /spaces/:id/tree gets an ETag for bodies up to 8 MB (http.ts ~550-561), so unchanged trees return 304 with no body. The server still builds the full readable tree per request (services.ts getTree ~1477). Options for a decision: (a) treeCache-first with fetch fallback, accepting snapshot freshness; (b) a new GET /pages/:id/children endpoint, which is fresh and smaller but adds API and server surface with its own access checks and tests.

## 18. Same X-while-busy gap in DocImportDialog and SheetImportDialog

Файл: `web/src/google/batchimportdialog.tsx`

Not changed: out of the scope of this item and not verified dynamically. web/src/google/DocImportDialog.tsx (~line 224) and SheetImportDialog.tsx (~line 135) guard closeOnEscape/closeOnClickOutside with busy but have no withCloseButton guard, so the X still closes them while busy. DocImportDialog's advance() also calls the host's close(), which sets the host session to null and could close a newer import dialog. The same batchClose-style guard would fix the X; the stale-close issue needs a decision about how close should target a session (for example, passing the session id).

## 19. Second import can replace an active batch run (GoogleImportHost)

Файл: `web/src/google/batchimportdialog.tsx`

Not changed: needs a product decision. web/src/google/GoogleImportHost.tsx open() guards only the picker (opening ref). A new request that arrives while a dialog is open still calls setSession with a new id, which unmounts the running dialog. With the new unmount stop, that run now halts instead of running invisibly. Whether to ignore or queue a new request while a session is open is for the product owner to decide.

## 20. Esc with focus in the AI question textarea still closes the AI drawer

Файл: `web/src/voice/voicebutton.tsx`

Verifier's adjacent bug. Mantine's Drawer closes on Esc from a window capture listener (node_modules/@mantine/core/esm/components/ModalBase/use-modal.mjs) unless the event target carries data-mantine-stop-propagation="true". The pill's controls now opt out; the textarea (web/src/ai/AiPanel.tsx, around line 483) does not. A dictation started with the mouse, with the caret in the textarea, still closes the drawer on Esc, and that unmount cancels the dictation. The fix belongs in AiPanel.tsx (closeOnEscape tied to the dictation phase, or the attribute on the textarea). That file is outside this item's scope, so I did not change it. Product choice: should Esc close the drawer or cancel dictation first?

## 21. Every changeset write reloads all changeset documents (agent.js:216-225)

Файл: `studio/lib/agent.js`

The problem is real but narrower than stated, and the fix is a store/schema design decision, so no code was changed. (1) The write path is not a full reload on every write: trimChangesets (agent.js:218) returns after a SQL count unless the count exceeds 220, so a full load happens about once per 21 writes (trim back to 200, then 21 more writes). (2) The read path is unconditional: listChangesets (agent.js:224) loads every changeset document, including entries, on each GET /api/projects/{pid}/changesets (app.js:627) and MCP list_changesets (mcp.js:99), then slices to the limit. (3) entries.after is only a hash (agent.js:207); the cost comes from entries.before payloads, capped at 480 KB per changeset (agent.js:202, 209). Measured with studio/lib/store.js SqliteStore on Node v25.2.1 and 221 changesets: about 0.3 KB per doc gives 0.8 ms for list+map+sort; about 470 KB per doc (the cap) gives about 212 ms of synchronous work per list call, and a trim costs about the same once per 21 writes. JsonStore.list returns in-memory references without JSON.parse, so the cost is SQLite-only. Why no fix was made: the suggested fix does not map onto the schema. docs is a single JSON text column (docs(col,id,data)) with no projection, and changeset ids are random hex, so oldest-first or ORDER BY at LIMIT needs either (a) a separate summary/index collection, which means a new service collection (PROJECT_COLS in app.js:31, the guard at app.js:138), dual writes in applyWithChangeset, decide and revert for consistency, a migration for existing changesets, and it would show up in the changes feed and webhooks; or (b) a new store method using json_extract with a JsonStore fallback. Either is a store-level design choice with migration cost, for an edge case that needs many near-cap changesets. Decision needed: accept the worst case (about 200 ms per call, rare) or approve the summary-index design.

## 22. Skip demo content when NODE_ENV=production

Файл: `server/src/seed.ts`

Product decision, not implemented. The README describes the quick-start seed as optional demo content and agent accounts, and that content is still created in production when SEED_ADMIN_PASSWORD is set. Skipping it would make the documented quick start a no-op. The security-relevant part (no default password in production, no admin on a live DB without a password) is fixed above. Related, out of scope: the seed still prints agent bearer tokens to stdout, which lands in docker logs.

## 23. Прев'ю посилань: чи вмикати назви сторінок для ботів

Файл: `server/src/link-preview.ts`

Product decision, left off by default. Bots (Telegram, Slack, Facebook and others) fetch a link without a login. With `seo.linkPreviewTitles` on, anyone who gets a `/p/<id>` or `/s/<key>` link sees the page and space names in the card, with no login. The names are limited to what every employee can read without a grant of their own: the check asks the permission engine as a person who is only in the "everyone" group, so a restricted page or space (granted to a group or to named people, or hidden from "everyone" on the page itself) shows only the brand. Content, excerpts, authors and tags are never sent, and drafts, trashed pages and archived spaces show only the brand too. What stays: a space key is short and can be guessed, so a name that is open to all employees is readable by anyone outside the company who guesses the key. Recommendation: keep the setting off until the question of public and guest links is decided (can links be shared outside the company, and may the title of an all-employees page be seen without a login).

## 24. Іконка й обкладинка сторінки оновлюють `updated_at` і `updated_by`

Файл: `server/src/services.ts`

Рішення за продуктом. Зміна іконки чи обкладинки веде себе як зміна тегів: оновлює дату й автора останньої зміни. Наслідки: сторінка без дати перевірки (`verified_at`) вважається свіжою після косметичної правки, а в стрічці змін з'являється запис про «оновлення». Рекомендація: не чіпати `updated_at` для суто візуальних полів, але для цього треба окремо перевірити інвалідацію кешу дерева (іконка тепер є в дереві).

## 25. Хто може закріплювати сторінки в «Почніть тут»

Файл: `server/src/routes/spaces.ts`, `server/src/services.ts` (`updateSpace`)

Закріплення змінює налаштування простору, тому зараз доступне лише адміністратору всього сервісу (перевірка `assertWorkspaceAdmin` в `updateSpace`; кнопка «Налаштувати» і пункт меню «Закріпити в просторі» показані за `me.isAdmin`). Власник простору (рівень admin на простір) закріплювати **не може**, хоч і показаний на вітрині як той, хто веде простір. Чи дозволити закріплення власникам простору й редакторам? Якщо так, потрібне окреме правило для поля `pinnedPageIds` на сервері й та сама умова в `SpacePage.tsx` та `PinPageAction.tsx`.

## 26. Налаштування читача в `localStorage`

Файл: `server/test/web-static-security.test.ts`

Режим фокусу (`hooks/useFocusMode.ts`, одне булеве значення) і розмір тексту статті (`hooks/useReadingFontSize.ts`, одне число) зберігаються в браузері. Їх додано в список дозволених для сховища, поруч із темою та чернетками. Це не секрети. Підтвердити виняток або зберігати на сервері в профілі.

## 27. Фірмовий колір WikiRazom

Файл: `web/src/theme.ts`, `web/src/components/BrandMark.tsx`, `web/public/*`

Власний знак і набір іконок застосунку зроблено, але акцентний колір лишено фіолетовим: колір бренду WikiRazom з брендбука невідомий. Щоб замінити, потрібні значення бренд-кольору (світлий і темний варіанти): `web/src/theme.ts` (палітра `brand`), токени `--app-accent*` у `web/src/styles.css`, `web/public/favicon.svg` та перегенерація іконок `node web/scripts/make-icons.mjs`.

## 28. Фото профілів замість ініціалів

Фото можна брати з Google після входу через Google (Етап 1 дорожньої карти). До того в аватарах лишаються ініціали людей і робот у кольоровому квадраті для агентів. CSP дозволяє зображення лише зі свого домену, тож зовнішні адреси фото треба проксувати або зберігати.

## 29. Позначка «написано агентом» на рівні розділів

Авторство блоків не зберігається: є лише автор останньої зміни сторінки й автор пропозиції. Тому позначка зроблена на рівні сторінки («Остання правка — агент …») та пропозиції. Щоб позначати абзаци, треба зберігати авторство блоків (зміна моделі даних і вигляду історії).

## 30. Контраст «найблідішого» тексту на фонах при наведенні

Файл: `web/src/styles.css`

Рівні тексту тепер розрізняються й проходять AA на основних поверхнях (`node web/scripts/contrast.mjs`). Поза цільовими поверхнями: світлий `--app-text-faint` при наведенні на `--app-surface-sunken` дає 4.32, темний на `--app-surface-raised` при наведенні дає 4.37 (нижче 4.5). Рекомендація: світлий faint `#626978`. Не застосовано, бо зміна зачепить усі мета-рядки.

## 31. Екскурсія для наявних співробітників

Файл: `server/src/schema.sql` (`users.tour_seen_at`), `web/src/components/onboarding/OnboardingHost.tsx`

Після розгортання першу екскурсію побачать усі наявні співробітники на головній сторінці, бо прапорець `tour_seen_at` порожній для всіх. Так новий інтерфейс пояснюється кожному. Якщо показувати її лише новим, існуючим користувачам можна одноразово позначити прапорець: `UPDATE users SET tour_seen_at = now() WHERE tour_seen_at IS NULL`. Ручний запуск з «Як користуватися» чи палітри прапорець не змінює, тож той, хто пройшов його до першого входу, побачить автоматичну версію один раз. Вирішити: показувати всім чи лише новим.

## 32. Чернетки: хто їх бачить

Файли: `server/src/discovery.ts`, `server/src/services.ts` (`getStartHere`, `getPagesMeta`, `getTree`), `server/src/search/run.ts`

Знайдено в ревʼю: правило «чернетку бачить лише власник» застосоване в «Нове в моїх просторах» (`recentChanges`), «Мої чернетки» і «Почніть тут», але **не** в дереві сторінок, `pages-meta` (рядки структури простору), «Продовжити читання», «Обране» та пошуку. Читач простору бачить чужу чернетку в дереві з бейджем «Чернетка» і може відкрити її за посиланням; пошук `is:draft` повертає її теж. Варіанти: (а) лишити як є і прибрати правило зі стрічок, бо чернетка не секретна, а лише «ще не готова»; (б) приховати чужі чернетки скрізь (дерево, пошук, `pages-meta`, останні перегляди, обране) і залишити пряме посилання для тих, хто його має; (в) окремий рівень доступу до чернеток. Рекомендація: (б), якщо чернетки мають бути приватними; тоді це окремий пакет роботи з тестами прав.

## 33. Режим редагування ховає іконку й обкладинку

Файл: `web/src/pages/PagePage.tsx`

У режимі читання над заголовком є іконка й обкладинка сторінки (їх змінюють відразу, без форми редагування). Коли відкрити «Редагувати», шапка зникає, заголовок стрибає вгору, і змінити іконку чи обкладинку під час правки не можна. Це може бути задумом (форма редагування окрема), але видно як стрибок. Варіанти: показувати шапку з іконкою й обкладинкою і в редагуванні, або лишити як є.

## 34. Простір у контексті не скидається при переході на інший маршрут

Файли: `web/src/components/SpaceContext.tsx`, `web/src/pages/SpacePage.tsx`, `web/src/pages/PagePage.tsx`, `web/src/components/SearchModal.tsx`

`SpaceContext.space` оновлюється лише після відповіді API. Поки вантажиться інший простір, команда палітри «Створити сторінку» бере попередній простір, а хлібні крихти на мить показують старий. Вікно дуже коротке (частки секунди), тож виправлення не зроблено: воно вимагає прив'язати контекст до маршруту (`/s/<ключ>`, `/p/<id>`) і чекати відповіді API перед показом команди.

## 35. Свайп від лівого краю й системний жест «назад»

Файл: `web/src/hooks/useEdgeSwipe.ts`

Зона відкриття панелі (20 px від краю) збігається із системним жестом «назад» на Android і iOS. Слухачі пасивні, тож браузер може виконати «назад» одночасно з відкриттям панелі. Перевірити на справжніх пристроях перед розгортанням; якщо конфлікт відчутний, збільшити зону або прибрати свайп на користь кнопки бургера.

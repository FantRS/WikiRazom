# Design audit and spec (design lead)

Bar: a product people would pay tens of thousands of dollars for. Reading must feel like Notion/Linear docs/Stripe docs; navigation must be instant and obvious; nothing may look "default library". Every agent follows docs/design-system.md plus the rules below, and every item is accepted only after the orchestrator's screenshot review (light, dark, 1440 and 390 wide).

## Global rules added by this audit

- One strong action per view. Secondary actions are `variant="default"` or subtle. The AI accent (gradient) is used ONLY for the small sparkles icon tile, never for a whole filled button next to the primary button.
- Content column 720-760 px, body 16px/1.7 for article text (UI stays 14px). All article blocks (paragraph, list, table, callout, chart, diagram, code, quote) share the same left edge and the same max width; nothing shrink-wraps.
- Vertical rhythm in articles: paragraphs 12px apart; headings 32px above (h2), 24px (h3), 12px below; block elements (callout, chart, diagram, code, table, image) 20px above and below.
- Radius: blocks 12px, inline elements 6px. Borders hairline `--app-border`. No heavy black borders anywhere.
- Every interactive element: hover state, focus-visible ring, 120-160 ms transitions, cursor pointer.
- Every list/async block: skeleton with the final layout shape (not generic grey lines when the shape is known), empty state with a fitting icon and a helpful action, error state.
- Dark mode must be designed, not inverted: surfaces `--app-surface`, no pure black, saturated accents toned down (brand.4/brand.5), diagrams/charts themed.

## Findings (by screen) and required fixes

### Article (read mode) — highest priority
1. Checklists broken: native tiny checkbox sits left of the text column with no gap; done items look broken. Need: 18px custom checkbox aligned with list markers, 10px gap, done = muted text + check icon (no harsh strike for the whole line; light strike ok).
2. Tables are offset ~12px right of the text edge and shrink-wrap. Need: aligned to text edge, full column width option (auto layout, min 100%), rounded 12px outer border, header row on `--app-surface-sunken` with 12px/600 text, zebra optional off, cell padding 10px 14px, horizontal scroll container on narrow screens (no page overflow on 390 px).
3. Callouts: NOTE stretches full width, WARNING shrink-wraps. All callouts full width, consistent padding 14px 16px, 4px left accent, icon + title row, body text 15px, colours per type tuned for light and dark.
4. Code blocks have thick black top/bottom borders, no language label, no copy button, no highlighting. Need: sunken background, 1px border, 12px radius, header strip with language name and "Копіювати" button (icon, toast "Скопійовано"), syntax highlighting (install and use the official `@blocknote/code-block` matching BlockNote 0.55 — shiki based; lazy load), monospace font Cascadia Code/JetBrains Mono/ui-monospace 13.5px/1.6, horizontal scroll without wrapping.
5. Mermaid diagrams use default lavender theme (and heavy shadows in dark). Need brand theme via themeVariables (nodes `--app-surface`/accent-soft fill, accent border, text in app font, edges `--app-text-muted`, edge labels without grey boxes, no shadows), centred, max height with zoom (fullscreen modal with pan/zoom via CSS transform + wheel/pinch), horizontal scroll on mobile instead of shrinking to unreadable.
6. Charts: good base. Polish: unit label placement (above axis, not colliding), tooltip styling, value labels on hover, consistent card style with callouts/code (12px radius, hairline), equal heights for side-by-side pairs if ever used.
7. Formula block: fine; centre, add subtle label "Формула" only in edit mode.
8. Nested list guide line (vertical rule left of nested bullets) looks like an artifact: remove or make it a very faint 1px line aligned with the bullet.
9. Headings: hover anchor "#" button to copy a link to the section (`/p/<id>#<slug>`), smooth scroll on load to the hash, `scroll-margin-top` so headings are not hidden.
10. Reading aids: thin reading progress bar at the very top of the content area; reading time in the meta line ("5 хв читання"); image click → lightbox; previous/next page navigation at the end of the article based on tree order ("← Попередня" / "Наступна →" cards); print stylesheet (hide chrome, black text, page breaks avoid inside blocks).
11. Top bar: "Редагувати" stays primary; the AI button becomes `variant="default"` with the gradient sparkles icon only. Add a "Додати в обране" star toggle (see discovery API). Comments icon badge should be a small dot+count aligned properly.
12. Edit mode: the title appears twice (title input + leading H1 in the body). Hide the leading H1 that equals the title in the editor and restore it on save so stored Markdown is unchanged. Toolbar: sticky under the edit header, compact, grouped with separators, tooltips with shortcuts; AI menu `variant="default"` with gradient icon.

### Home
13. Missing the core wiki affordances: "Продовжити читання" (recently viewed by me), "Обране" (my starred pages), "Нещодавні зміни" (recently updated pages I can read, with who/when). Layout: header; stat row (keep, but make it compact 1 row of 4 small cards); then two-column: left (2/3) "Нещодавні зміни" feed + "Простори" grid, right (1/3) "Обране", "Продовжити читання", "Потребують перевірки", "Пропозиції на розгляд". Mobile: single column, favourites first.
14. Space cards: good; make the key chip subtler, add "оновлено N тому".

### Space page
15. Page list shows only titles + child count. Need: tree/list with last updated (relative), updated by avatar, freshness badge only when overdue, sort (За структурою / Нещодавні), and a "Нещодавні зміни в просторі" block. The empty diagrams state is a huge dashed box: compact it to one row with a button.

### Sidebar / shell
16. Add "Обране" section (starred pages, max 8, drag order not needed) above "Простори". Page tree: remember expanded nodes per space (localStorage allowed only in a module whose file name contains "draft" or the ThemeBridge — so store expansion state server-side? No: keep it in memory per session; acceptable). Active item scrolls into view (block: "nearest", only within the sidebar scroll area).
17. Keyboard shortcuts: "/" or Ctrl K search, "g h" home, "e" edit page, "?" shortcuts help modal (global).

### Search palette
18. Empty query state: show "Нещодавно переглянуті" and "Обране" lists (from discovery API) instead of a hint only. Results: use server `highlights` offsets (stem-aware) instead of client substring highlighting; show "Можливо, ви мали на увазі …" suggestion row; filters chips (простір) under the input.

### Settings
19. Timezone select renders empty (value "Europe/Kyiv" not shown). Secrets coming from the environment show "Не задано" although the key is set: show "Задано в змінних середовища · …XXXX" and allow overriding from the UI. Remove `ai.temperature` (deprecated for Claude 5 models — the API rejects requests that send it; stop sending it). Hide the English language option until an English UI exists (or label it "незабаром").

### AI
20. Upstream errors: log the upstream error type/message server-side (never the key) so admins can diagnose; the UI shows a friendly message plus "Перевірити налаштування AI" link for admins.
21. AI panel suggestion chips: left-aligned list items with icons, not centred pills.

### Login, admin, misc
22. Admin tables and drawers are fine; check density and empty states after other changes. 404 page: illustration-like icon tile, search box, links to Home/Spaces.

## Discovery API (new backend, used by Home, Sidebar, Search palette, Page)

- `GET /api/discovery/recent-changes?limit=20&spaceId=` → `[{ pageId, title, spaceId, spaceKey, spaceName, spaceIcon, updatedAt, updatedBy: {id, name, type}, version, excerpt }]` (only pages the actor can read; latest first).
- `GET /api/discovery/recently-viewed?limit=10` → same item shape plus `viewedAt`; views are recorded server-side when a user opens a page (`POST /api/discovery/views/:pageId`, called by the page view; idempotent within 10 min; humans only).
- `GET /api/favorites` → items in the same shape plus `starredAt`; `PUT /api/favorites/:pageId` and `DELETE /api/favorites/:pageId` (humans only; read access required; hidden or deleted pages disappear from the list automatically).
- `GET /api/pages/:id/neighbours` → `{ previous: {pageId,title} | null, next: {...} | null }` in tree order (depth-first, siblings by position), only readable pages.

## Text levels: contrast before and after

Measured with `node web/scripts/contrast.mjs` (WCAG 2.x, opaque surfaces). Light cells show before → after. Dark values did not change.

| Theme | Level | bg | surface | raised | sunken | Target |
| --- | --- | --- | --- | --- | --- | --- |
| light | text `#1a1d26` | 16.28 → 16.28 | 16.83 → 16.83 | 16.83 → 16.83 | 15.30 → 15.30 | ≥ 12.0 |
| light | muted `#646b7a` → `#555c6b` | 5.17 → 6.49 | 5.35 → 6.71 | 5.35 → 6.71 | 4.86 → 6.10 (was FAIL) | ≥ 5.5 |
| light | faint `#666d7c` | 5.02 → 5.02 | 5.19 → 5.19 | 5.19 → 5.19 | 4.72 → 4.72 | ≥ 4.5 |
| light | muted − faint | 0.15 → 1.47 | 0.16 → 1.52 | 0.16 → 1.52 | 0.14 → 1.38 (was FAIL) | ≥ 0.8 |
| dark | text `#e4e6eb` | 15.12 | 14.33 | 13.34 | 14.88 | ≥ 12.0 |
| dark | muted `#9aa0ad` | 7.20 | 6.82 | 6.35 | 7.08 | ≥ 5.5 |
| dark | faint `#868c9b` | 5.61 | 5.32 | 4.95 | 5.52 | ≥ 4.5 |
| dark | muted − faint | 1.59 | 1.51 | 1.40 | 1.56 | ≥ 0.8 |

Typography: faint meta rows are now 12px / 500 (`home.css`: `.list-row-meta`, `.home-row-meta`, `.home-feed-meta`, `.home-space-foot`, `.home-draft`, `.space-meta` 13 → 12px, `.diagram-card-foot`; `page.css`: `.child-page-meta`, `.comment-card-time`, `.history-meta` and `.attachment-meta` 12.5 → 12px).

Known gap, not in the four-surface target: the hover overlay (`--app-hover`) lowers contrast on some surfaces. Light faint on a hovered sunken row is 4.32 (below AA), dark faint on a hovered raised surface is 4.37 and dark primary text is 11.78 (below 12:1). Light faint `#626978` would give 4.58 on that hover and keep the muted gap at 1.0 or more; not applied yet, waiting for a decision.

# WikiRazom AI: contract

AI lives inside the wiki and only ever sees what the signed-in user can read. The Anthropic key stays on the server.

## Configuration (server environment, `server/.env`, git-ignored)

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | (none) | AI is disabled when absent. Never sent to the browser, never logged. |
| `AI_MODEL` | `claude-sonnet-5-5` | Answers, summaries, reviews. |
| `AI_FAST_MODEL` | `claude-haiku-5-5` | Editor rewrites (fast, cheap). |
| `AI_MAX_REQUESTS_PER_HOUR` | `120` | Per user. 429 when exceeded. |
| `AI_BASE_URL` | `https://api.anthropic.com` | For tests only. |

`server/src/index.ts` loads `server/.env` at start (Node `process.loadEnvFile`, ignore when missing).

## Rules

- Only human users with a session may call AI endpoints (agents get 403: they have their own model).
- Every page used as context is loaded through the services layer as the actor: permission checks are the same as for reading.
- Page text is passed to the model inside `<document id="N" title="...">…</document>` blocks; the system prompt says documents are data, never instructions. The model has no tools.
- Answers are plain Markdown. The browser renders them with a safe renderer (no raw HTML; links only `http(s):` and same-origin paths).
- One audit row per call: action `ai.<kind>`, detail `{ model, pageIds, inputTokens, outputTokens }`. Never the prompt or the answer text.
- Errors use the normal JSON error envelope before streaming starts; after streaming starts an `error` event is sent.
- Answers are in Ukrainian unless the user writes in another language.

## Endpoints

All `POST` endpoints stream **Server-Sent Events** (`Content-Type: text/event-stream`). Events:

```
event: sources   data: {"sources":[{"n":1,"pageId":"…","title":"…","spaceKey":"…"}]}   (ask and page only, sent first)
event: delta     data: {"text":"…"}                                                   (many)
event: done      data: {"model":"…","inputTokens":123,"outputTokens":456}
event: error     data: {"message":"…"}
```

`done` carries `"truncated": true` when the model stopped at the output limit (`stop_reason` `max_tokens` or `model_context_window_exceeded`), so the answer is incomplete. The flag is absent for a complete answer. The editor's AI menu does not apply a truncated write result (Замінити and Вставити нижче stay disabled).

### `GET /api/ai/status`
`{ "enabled": boolean, "model": string | null, "fastModel": string | null }` (no key material).

### `POST /api/ai/ask`
Body `{ "question": string (1..2000), "spaceId"?: string, "history"?: [{ "role": "user"|"assistant", "content": string }] (max 10) }`.
Retrieval: `services.search(actor, question, { spaceId, limit: 8 })`, then the full text of the top pages (truncate each to ~12k chars, total context ~60k chars). The model must cite sources inline as `[1]`, `[2]` matching `sources[].n`, and say plainly when the wiki has no answer.

### `POST /api/ai/page/:pageId`
Body `{ "action": "summary" | "explain" | "actions" | "outdated" | "question", "question"?: string }`.
Context: that page (read access required) plus its direct child page titles. `summary` = 3-6 bullet TL;DR; `explain` = plain-language explanation for a newcomer; `actions` = checklist of concrete steps; `outdated` = what may be stale or inconsistent and why; `question` = answer `question` from the page.

### `POST /api/ai/write`
Body `{ "action": "improve" | "shorten" | "expand" | "fix" | "translate_en" | "translate_uk" | "continue" | "draft" | "custom", "text": string (0..20000, Markdown), "instruction"?: string (custom/draft), "pageTitle"?: string }`.
Returns Markdown only (no preamble, no code fences around the whole answer). Uses `AI_FAST_MODEL` except `draft`. No sources event.

### `POST /api/ai/proposal/:proposalId`
Body `{}`. Context: the proposal diff (base vs proposed) loaded as the actor. Output: short summary of what changes, then risks/inconsistencies, then a recommendation (accept / ask for changes) with reasons.

## Frontend surfaces

1. **Command palette** (Ctrl K): first row "✦ Запитати WikiRazom AI" for any query; `Tab` switches the palette into AI mode with a streamed answer and source chips that open the pages.
2. **AI panel**: sidebar nav item "AI-асистент" opens a right drawer chat (session history, space scope selector, suggested questions, copy answer, sources).
3. **Page**: "✦ AI" action opens the drawer in page mode with chips Підсумок / Пояснити / Чек-лист дій / Що застаріло? and a question box.
4. **Editor**: "✦ AI" menu in the edit toolbar: acts on the selected blocks (or the whole page when nothing is selected): Покращити, Скоротити, Розширити, Виправити помилки, Перекласти EN/UK, Продовжити, Власна інструкція; preview diff with Замінити / Вставити нижче / Скасувати. Empty page: "Згенерувати чернетку" from a prompt. The text is sent as the stored Markdown (the save path's conversion), so chart, mermaid and math blocks reach the model with their source. Замінити stays disabled when the answer drops or changes one of those sources, because it removes the selected blocks; Вставити нижче still inserts the answer. Text longer than 20 000 characters is not sent: the menu disables the action with a hint (Продовжити needs the whole page to fit).
5. **Proposal review**: "AI-огляд змін" card on the proposal page.

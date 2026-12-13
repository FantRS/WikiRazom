# Google Drive, Docs and Sheets: contract

Goal: moving knowledge from Google into the wiki takes seconds. Three layers.

## 1. Paste (no setup)

The editor normalizes clipboard HTML from Google Docs, Google Sheets, Microsoft Word/Excel and LibreOffice before BlockNote parses it:
- Google Docs wraps everything in `<b id="docs-internal-guid-…" style="font-weight:normal">` and expresses formatting with inline styles (`font-weight:700`, `font-style:italic`, `text-decoration:underline|line-through`, `vertical-align:super|sub`). Convert those to semantic tags, drop the wrapper, keep headings, nested lists (Docs nests by `margin-left` / `aria-level`), links (unwrap `https://www.google.com/url?q=` redirects), tables, and line breaks.
- Sheets/Excel/LibreOffice tables (`<table>` with `<col>`/`<td style>` and `google-sheets-html-origin`) become a clean table, the first row a header row; merged cells are expanded; numbers keep their displayed text.
- Plain-text paste with tabs on several lines (TSV) becomes a table.
- After a tabular paste, a small inline prompt offers "Перетворити на графік" (opens the chart editor with the data).
- Images in pasted HTML: `data:` images are uploaded as attachments; `https://*.googleusercontent.com/…` images are re-hosted through `POST /api/pages/:id/attachments/from-url` (server fetch, allowlist below), and the block points at the attachment. Other remote images stay as links.

## 2. Drive import (needs admin setup)

Settings section `google` (Google Drive):
- `google.enabled` boolean = false (client)
- `google.clientId` string (client) — OAuth 2.0 Web client ID
- `google.apiKey` string (client) — browser API key restricted by HTTP referrer to this site and to the Picker API (not a secret by design, but admin-only to edit)
- `google.appId` string (client) — Cloud project number (Picker `setAppId`)
- `google.hostedDomain` string = "" (client) — optional Google Workspace domain hint (`hd`)
- `google.allowFolderImport` boolean = true (client), `google.maxFilesPerImport` integer 1..500 = 100 (client)

When `google.enabled` is true, the SPA CSP adds exactly: `script-src https://apis.google.com https://accounts.google.com`; `frame-src https://docs.google.com https://drive.google.com https://accounts.google.com https://content.googleapis.com`; `connect-src https://www.googleapis.com https://content.googleapis.com https://sheets.googleapis.com`; `img-src https://*.googleusercontent.com https://drive-thirdparty.googleusercontent.com`. Otherwise the CSP is unchanged.

Browser flow (no Google tokens ever reach our server):
1. Google Identity Services token client (`https://accounts.google.com/gsi/client`), scope `https://www.googleapis.com/auth/drive.file` (only files the user picks) plus `https://www.googleapis.com/auth/spreadsheets.readonly` only when a Sheet is imported by range. Tokens live in memory only.
2. Google Picker (`https://apis.google.com/js/api.js`, `gapi.load("picker")`) with views: Docs, Sheets, folders, PDFs/images/Office files; multi-select; `setOAuthToken`, `setDeveloperKey(apiKey)`, `setAppId(appId)`, `setLocale("uk")`.
3. Per picked item:
   - Google Doc → `GET https://www.googleapis.com/drive/v3/files/{id}/export?mimeType=text/markdown` (fallback `text/html` → BlockNote HTML parse → Markdown). Preview, then create a page (title = file name) in the chosen space/parent; embedded images re-hosted via from-url.
   - Google Sheet → list tabs (`sheets.googleapis.com/v4/spreadsheets/{id}?fields=sheets.properties`), user picks tab + optional range (A1) → `values.get` → insert as Markdown table or ```chart (chart editor prefilled).
   - Folder (when allowed) → walk children (Drive `files.list` with `q='{id}' in parents`), mirror as a page tree (folders become pages with child lists; Docs become pages; other files become attachments of the folder page); progress dialog with per-item status, skip/continue on errors, max `google.maxFilesPerImport`.
   - PDF/Office/images → download (`alt=media`) → upload as attachment of the current/new page (existing MIME allowlist and size limit apply).
4. Each created page records its source in the first line of the page body as a small note: `> [!NOTE]` "Імпортовано з Google Drive: <link>" (optional, on by default in the import dialog).

## 3. Google links

A pasted or typed link to `docs.google.com/{document|spreadsheets|presentation|forms}/d/<id>` or `drive.google.com/file/d/<id>` renders in read mode as a card (Google product icon, file kind, "Відкрити в Google"); an option "Вбудувати перегляд" turns it into an embed block (iframe of the `/preview` URL, sandboxed, lazy, 16:10, resizable height) — embeds load only when `google.enabled` (CSP).

## Server endpoint for re-hosting images

`POST /api/pages/:id/attachments/from-url` body `{ url }`: edit access to the page required; https only; host must match `*.googleusercontent.com`, `docs.google.com` or `drive.google.com` (exact suffix match after URL parsing, no IP literals, no redirects to other hosts, resolved address must not be private); 10 s timeout; size limit and MIME allowlist like normal uploads (magic-byte sniffing); returns the attachment DTO. Audit `attachment.upload` with `{ source: "url", host }`.

# Confluence import: design

Status: spaces, the page tree, text, labels, attachments, repeat runs, the report, the dry run and the CLI are implemented.
Permissions (`--permissions`, `--users`, `--user-map`) and the space export ZIP are not yet.

## Goal

Move a team's knowledge base from Atlassian Confluence (Server, Data Center or Cloud) into WikiRazom: spaces, the page tree,
page text, attachments, internal links, labels and access restrictions. The import is repeatable: a second run updates what
changed in Confluence and never creates duplicates. The importer is generic: nothing in it is specific to one company.

Out of scope for the first version: page history (only the current version is imported), comments, blog posts, Confluence
templates, user avatars, app (plugin) data. Each can be added later on the same mapping table.

## Sources

| Source | Reaches | Use |
|---|---|---|
| **REST API v1** (`/rest/api/…`, Cloud: `/wiki/rest/api/…`) | Server/DC 6.0+, Cloud | Default. Works against a live instance, incremental, reads restrictions |
| **Space export ZIP** (XML: `entities.xml` + `attachments/`) | Server/DC, Cloud | Phase 2. Offline import when the instance cannot be reached |

Database access is not a source: it ties the importer to one schema version and one DBMS.

REST calls used:

| Call | For |
|---|---|
| `GET /rest/api/space/{key}` | space name and description |
| `GET /rest/api/content?spaceKey=…&type=page&status=current&expand=…` (paged) | pages of a space |
| `GET /rest/api/content/search?cql=…` (paged) | selection by CQL |
| `GET /rest/api/content/{id}?expand=body.storage,version,ancestors,space,metadata.labels,history` | one page |
| `GET /rest/api/content/{id}/child/attachment?expand=version` (paged) + `_links.download` | attachments |
| `GET /rest/api/user?key=…` (Server/DC) or `?accountId=…` (Cloud) | display names of mentioned people, once per person |
| `GET /rest/api/content/{id}/restriction/byOperation` | page restrictions |
| `GET /rest/api/space/{key}?expand=permissions` (Cloud); JSON-RPC `getSpacePermissionSets` (Server/DC, no REST equivalent; to be verified on 6.x and 8.x) | space permissions, when `--permissions` is on |

Auth: Basic (user + password or Cloud API token) or Bearer (Data Center personal access token). Credentials come only from
environment variables (`CONFLUENCE_USER`, `CONFLUENCE_PASSWORD` or `CONFLUENCE_TOKEN`), never from arguments, and are never
logged. Requests: configurable concurrency (default 4), retries with backoff on network errors, 429 (honouring
`Retry-After`) and 5xx. Attachment downloads are accepted only from the base URL's origin.

## Running it

```sh
CONFLUENCE_USER=… CONFLUENCE_PASSWORD=… npm run import:confluence -w server -- \
  --url https://confluence.example.com --as admin@example.com \
  --space DOCS --space HR [--target DOCS=docs] [--pages ids.txt] [--cql "…"] \
  [--permissions] [--users existing|create] [--user-map users.csv] \
  [--dry-run --out ./import-preview] [--report ./import-report.jsonl] [--source-note] [--recreate-deleted] [--concurrency 4]
```

| Option | Meaning |
|---|---|
| `--url` | Confluence base URL (Cloud: `https://<site>.atlassian.net/wiki`) |
| `--as` | Email of a WikiRazom workspace admin. Every write runs as this user through the services layer, with the usual permission checks and audit rows |
| `--space KEY` (repeatable) | Import these spaces |
| `--pages FILE` | Import only the listed Confluence page ids (one per line), plus their ancestors so the tree stays whole |
| `--cql` | Import the pages a CQL query returns, plus their ancestors |
| `--target KEY=key` | Target WikiRazom space key. Default: the Confluence key made safe (`[A-Za-z0-9_-]{1,32}`), created if missing |
| `--permissions` | Import space permissions and page restrictions (below). Off by default: imported pages inherit the target space's grants |
| `--users` | `existing` (default): restrictions name only users that already exist in WikiRazom, others are reported. `create`: missing users are created without a usable password; they sign in through OIDC or after an admin sets a password |
| `--user-map FILE` | CSV `confluence_user,email` for instances that hide emails (Cloud privacy settings) |
| `--dry-run` | Read and convert, write nothing. With `--out`, the converted Markdown is written as files for review |
| `--report` | JSON Lines report, one line per page (below) |
| `--source-note` | Put a `> [!NOTE]` line with the original URL at the top of each page (same as the Google Drive import). Off by default |
| `--recreate-deleted` | Create again the pages imported before and deleted in WikiRazom since |
| `--concurrency` | Requests to Confluence at once, default 4 |

With PGlite the wiki server must be stopped (one process per data directory). With PostgreSQL the import may run while the
server is up; the server indexes the new pages for search on its next sweep.

## Mapping

### Structure

| Confluence | WikiRazom |
|---|---|
| Space | Space (key, name, description) |
| Page tree (ancestors) | Page tree (`parent_id`, sibling order by Confluence `position` then title) |
| Space home page | Top-level page, pinned in the space |
| Labels | Page tags (up to 50 characters, de-duplicated without case) |
| Page title | Title (1–300 characters, trimmed) |
| Drafts, trashed pages, blog posts | Skipped |

### Text (storage format → canonical Markdown)

Storage format is XHTML with `ac:` and `ri:` elements. It is well-formed XML, so it is parsed as XML with saxes (HTML named
entities such as `&nbsp;` resolved through `entities`; both explicit server dependencies, already in the lockfile through
jsdom) and turned into Markdown, then passed through `normalizeMarkdown` so the stored text is exactly what the editor saves.

| Storage | Markdown |
|---|---|
| `h1`–`h6`, `p`, `strong`/`em`/`code`/`s`, `ul`/`ol`/`li`, `blockquote`, `hr`, `br` | Same constructs. `h1` becomes `##`: the page title is the top heading |
| `pre`, `code` and `noformat` macros (CDATA body, `language` parameter) | Fenced code block |
| `table` | GFM table. Header row from `th` or from the first row. Cells with `colspan`/`rowspan`, nested tables or block content are flattened; the page gets a warning |
| `ac:task-list` | `- [ ]` / `- [x]` checklist |
| `ac:link` + `ri:page` | `[title](/p/<id>)` when the target is imported; otherwise a link to the original Confluence URL and a warning |
| `ac:link` + `ri:attachment` | `[file](/api/attachments/<id>)` |
| `ac:link` + `ri:user` | The user's display name as text |
| `ac:link` + `ri:url`, `a href` | `[text](url)` |
| `ac:image` + `ri:attachment` / `ri:url` | `![alt](/api/attachments/<id>)` / `![alt](url)` |
| `ac:emoticon` | Emoji |
| `ac:inline-comment-marker` | Its text |

Macros (`ac:structured-macro`), through a registry so a team can add converters for its own apps:

| Macro | Markdown |
|---|---|
| `info`, `tip`, `note`, `warning` | `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!CAUTION]` (Confluence `note` is the yellow box, `warning` the red one); the `title` parameter becomes a bold first line |
| `panel` | `> [!NOTE]` with the title |
| `expand` | Collapsible block (`<details>`, see [collapsible-block.md](collapsible-block.md)) titled with the `title` parameter, or "Розгорнути" / "Expand" in the workspace language when it has none; an empty one is dropped |
| `code`, `noformat` | Fenced code block |
| `toc`, `children`, `pagetree`, `anchor` | Dropped: WikiRazom shows headings and subpages itself |
| `view-file`, `viewpdf`, `viewdoc`, `viewxls`, `viewppt`, `multimedia` | Link to the attachment |
| `attachments` | List of links to the page's attachments |
| `status` | `**TEXT**` |
| `excerpt` | Its body |
| `include`, `excerpt-include` | Link to the included page |
| `jira` | Link to the issue |
| `details` | Its body (a table) |
| `section`, `column` | Bodies one after another |
| `recently-updated`, `contentbylabel`, `livesearch`, `blog-posts` | Dropped with a warning |
| Any other macro | `> [!WARNING]` "Macro *name* was not imported" with a link to the original page; the page gets a warning |

### Attachments

The current version of each attachment of an imported page is downloaded and stored through `uploadAttachment`, so the
usual type allowlist, content signature check, size limit (`content.maxUploadMb`) and antivirus apply. A refused file is
reported and the page links to the original URL instead. Equal files are stored once (attachments are keyed by SHA-256).

### Permissions (`--permissions`)

| Confluence | WikiRazom |
|---|---|
| Group | Group with the same name (created if missing); members are the imported users |
| Group of all users (`confluence-users`, `users`) | The built-in "everyone" group |
| Space permission *view* | Space grant `read` |
| Space permission *add page* / *edit* | Space grant `edit` |
| Space admin | Space grant `admin` |
| Anonymous access | Not imported (WikiRazom has none); reported |
| Page *view* restriction (inherited by descendants in Confluence) | On the page: `none` for "everyone" and `read` (or `edit` when the principal also has edit) for each listed user and group. WikiRazom grants already apply to the subtree |
| Page *edit* restriction (not inherited in Confluence) | On the page: `read` for "everyone", `edit` for the listed principals. Because WikiRazom grants apply to the subtree, the importer copies the space's grants onto the page's direct children so they keep the space's rights |

Users are matched by email. Restrictions that name an unknown user are reported (or the user is created with
`--users create`).

### Authors and dates

Pages are written by the `--as` admin, so `created_by` and the revision author are that admin and the dates are the import
time. The original author, creation date, last-modified date and URL are kept in the mapping table (below) and shown on the
page as "Imported from Confluence" provenance (a follow-up UI change).

## Repeat runs

New table:

```sql
CREATE TABLE IF NOT EXISTS import_sources (
    source TEXT NOT NULL,            -- 'confluence:' + normalised base URL
    kind TEXT NOT NULL CHECK (kind IN ('space', 'page', 'attachment')),
    source_id TEXT NOT NULL,         -- Confluence id or space key
    target_id TEXT NOT NULL,         -- WikiRazom id
    source_version INTEGER,          -- Confluence version number at import
    target_version INTEGER,          -- WikiRazom page version written by the import
    source_url TEXT NOT NULL DEFAULT '',
    source_author TEXT NOT NULL DEFAULT '',
    source_created_at TIMESTAMPTZ,
    source_updated_at TIMESTAMPTZ,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (source, kind, source_id)
);
CREATE INDEX IF NOT EXISTS import_sources_target_idx ON import_sources(target_id);
```

| Confluence page | WikiRazom page | Action |
|---|---|---|
| Not imported yet | — | Create |
| Same version as last import | any | Skip |
| Newer version | Unchanged since the import (`version = target_version`) | Update |
| Newer version | Edited in WikiRazom since the import | **Proposal** with the new text (no overwrite); reported as a conflict |
| Moved in Confluence | Unchanged since the import | Move to the new parent |
| Moved in Confluence | Edited in WikiRazom since the import | Left where it is: the people who edit it decide where it lives |
| Deleted in Confluence (whole-space import only) | — | Left as is; reported as `removed-at-source` |

Deleted WikiRazom pages that are in the table are not re-created unless `--recreate-deleted` is given; they are reported as
`deleted-here`. A page moved in WikiRazom without an edit is moved back on the next run that finds it under another parent
than the import put it: the table keeps no Confluence parent to tell a local move from a Confluence one.

Attachments are recorded with their Confluence version. A new file version does not change the page version in Confluence,
so every run lists the files of every imported page (one request per page): a new or changed file makes the page an update
(or a conflict). The old file is removed once the page is rewritten and no live page links to it any more; a page in
conflict keeps it. A file the wiki refused (type, size, antivirus) is remembered and tried again only when it or its page
changes; a network failure is tried again on the next run.

The record key is the Confluence address given with `--url`. A space that already holds pages imported from another
address is refused, so the same Confluence reached as `http://` and `https://`, or under a new domain, is never copied twice.

A failure stays local: an unreadable page or ancestor, a space key taken by an archived space, or a page that cannot be
written is reported as `failed` and the rest of the import goes on.

## Writes

Through `createServices(db)` as the `--as` actor, like `seed.ts`. Per page:

1. Pass 1, in tree order: create missing pages (title, parent) and record them, so every page id is known before any
   text is converted; move pages whose parent changed. A space home page created now is pinned while the space has room.
2. Pass 2: upload new or changed attachments.
3. Pass 3: convert the text with all page and attachment ids resolved and save it with the labels as tags (`updatePage`,
   message "Imported from Confluence"), or a proposal for a conflict (above). A label longer than a tag allows is reported.
4. Pass 4 (`--permissions`): groups, space grants, page grants.

A newly created page therefore has two revisions: the empty one from pass 1 and the imported text.

## Report

One JSON line per page:

```json
{"sourceId":"123","url":"https://…","title":"…","space":"DOCS","targetId":"…",
 "action":"created|updated|skipped|conflict|failed|deleted-here|removed-at-source","moved":true,
 "attachments":{"imported":3,"refused":[{"fileName":"setup.exe","reason":"…"}]},
 "warnings":[{"code":"table-flattened"},{"code":"macro-unsupported","detail":"roadmap"}],"error":"…"}
```

plus a summary at the end: counts per action, warnings by kind, refused attachments by reason, unknown users.

## Code layout

| File | Role |
|---|---|
| `server/src/import/confluence/client.ts` | REST client: auth, paging, retries, downloads |
| `server/src/import/confluence/storage.ts` | Storage format → Markdown, pure (no I/O) |
| `server/src/import/confluence/xml.ts` | Storage parser: a small element tree |
| `server/src/import/confluence/macros.ts` | Macro converter registry |
| `server/src/import/confluence/labels.ts` | Text written into pages (notes, revision message), uk/en |
| `server/src/import/confluence/permissions.ts` | Permission and restriction mapping, pure |
| `server/src/import/sources.ts` | The mapping table (`import_sources`), shared by every importer |
| `server/src/import/confluence/run.ts` | Selection, the passes, the report |
| `server/scripts/import-confluence.ts` | CLI |

Later, an admin page can start the same `run.ts` as a background job.

## Tests

All fixtures are invented. `storage.test.ts`: every element and macro in the tables above, plus unknown macros and broken
markup. `permissions.test.ts`: the mapping table. `import-confluence.test.ts`: a fake Confluence REST server (local HTTP,
like the webhook and digest tests) against PGlite and PostgreSQL: first import, repeat run, update, conflict to proposal,
move, refused attachment, restrictions, dry run.

## Open questions

1. One revision instead of two for a new page (pass 1 + pass 3) would need an import-only service method that creates the
   page with its attachments and text in one transaction. Worth it?
2. Should comments be imported (as comments by the admin with "Author, date" at the top)?
3. Should page history be imported (each Confluence version as a revision)? It multiplies time and storage.

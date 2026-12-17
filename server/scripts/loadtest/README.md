# Load test for WikiRazom

Simulates employees (cookie sessions, browsing, search, edits, comments, uploads) and AI agents (MCP over HTTP with
Bearer tokens) against the real application code, then writes a report and checks it against the SLO.

Set `WIKI_LOAD_SPLIT=1` to run the generator in a child process. The parent samples the server while the client reports request timings over IPC. GitHub Actions uses this mode. Leave the variable unset for an in-process comparison.

For a 500-user run, use `gh workflow run scheduled.yml -f users=500 -f sustained=true -f scanner=true`. Manual runs default to Linux ARM64 with the locked embedded PostgreSQL build, 15 pooled connections and a 128 KiB GIN pending list. Linux x64 uses the runner's PostgreSQL with LZ4 where available. The standard nightly run stays at 100 users on x64. Every load profile adds 40 agents. The sustained profile keeps the 25 s ramp, 60 s warmup and 300 s measurement window.

Compare results on the same architecture, PostgreSQL version and compression settings. Hosted CPU availability varies. A passing run on one machine does not establish capacity on another. Check the CPU model, request mix, queue depth and latencies before choosing a deployment size.

For the sustained GitHub Actions profile, use `NODE_ENV=production`, `PG_PREPARED_READS=1` and `WIKI_LOAD_SPLIT=1`. The prepared read option reuses up to 128 named parameterized SELECT statements per PostgreSQL pool on direct connections. It is off by default. Leave it off when a connection proxy cannot preserve named statements across transactions. Query results and parameters are never cached by this option.

Use `WIKI_LOAD_TOAST=lz4` to request LZ4 compression for a newly seeded temporary PostgreSQL database, as in Actions. The report records the active TOAST setting. External and existing databases are untouched. Builds without LZ4 keep their default compression.

Use `WIKI_LOAD_WARMUP=60` for a separate minute of mixed traffic before the measured window. Warmup errors and failed virtual users fail the run. Set `WIKI_LOAD_SEED=12345` for repeatable random sequences. Concurrent request ordering, timestamps and IDs can still differ.

Run from `server/`:

```powershell
npm run loadtest -- --duration 20 --users 50 --agents 10     # smoke
npm run loadtest -- --duration 60 --users 200 --agents 40    # target
npm run loadtest -- --stress                                 # saturation: 50, 100, 200, 400 users, no pauses
```

Reports go to `scripts/loadtest/out/report-<timestamp>.md` and `.json` (the whole `out/` folder is git-ignored).

In local runs, each timeline sample includes the sum and maximum duration of GC events delivered by Node's PerformanceObserver during the interval (gcMs and gcMaxMs, in milliseconds). These cover the main isolate only and may overlap other work. In split mode the load generator runs separately. External runs report null because server GC is unavailable.

## Modes

| Command | What it does |
| --- | --- |
| default | Starts a throwaway embedded PostgreSQL (temp dir, port chosen at random), seeds it, starts the app in-process on `127.0.0.1`, runs, deletes everything. |
| `--seed-only` | Seeds a persistent cluster in `out/pgdata` and writes `out/accounts.json` (test passwords and agent tokens). Stops PostgreSQL. |
| `--no-seed` | Starts `out/pgdata` with the existing data and `out/accounts.json`, runs the in-process server. Use after `--seed-only`. |
| `--external URL --accounts out/accounts.json` | Runs against a server that is already running, for example `DATABASE_URL=... npm start`. Client-side metrics only. |

`--seed-only`, `--no-seed` and `--external` cannot be combined with each other (except that `--external` implies no seeding).

## Flags

| Flag | Default | Meaning |
| --- | --- | --- |
| `--duration <s>` | 60 | Measured window. With `--stress` it is per step, default 30. |
| `--users <n>` | 200 | Employee virtual users. Accounts are assigned round-robin, so more VUs than the 500 seeded users reuse accounts (separate sessions). |
| `--agents <n>` | 40 | Agent workers. Tokens are reused round-robin beyond the 40 seeded agents. |
| `--think <f>` | 1 | Scale for pauses. 1 = employees pause 1-4 s, agents 0.5-2 s. 0 = no pauses. |
| `--ramp <s>` | 10 | Logins are staggered across this many seconds. The window opens once every VU is ready. |
| `--stress` | off | Sets think to 0. Runs one step per entry of `--steps` (default `50,100,200,400`). Agents per step = min(`--agents`, N/5). Reports the saturation point. |
| `--steps <list>` | `50,100,200,400` | Concurrency steps for `--stress`. |

Exit code: 0 when all SLO checks pass (or in `--stress` mode), 1 when a normal run fails the SLO, 2 for bad flags.

## Dataset (seed.ts)

Created in bulk SQL, except groups, spaces, grants, agents, tokens (through the services layer):

- 500 users (3 admins), one scrypt hash computed once and shared; password `loadtest-pass-123`.
- 10 groups (each user in two), 20 spaces; `everyone` reads most spaces, three are restricted.
- 3,000 pages in 20 spaces: random trees, depth capped at 6, 2-20 K characters of Ukrainian Markdown (headings,
  lists, numbered steps, code, quotes). About a quarter have two revisions. About 35% have a review interval.
- 30 page-level denies and 20 page-level comment grants.
- 40 agents (25 may propose, 15 are comment-only with a narrower tool list), each with 3 space grants and a token.
- 2,000 comments (10% by agents), 300 open proposals (edits with full content, some based on an older version, some
  create-proposals), 150 small PNG attachments (not in the original spec; needed so attachment lists are non-empty).
- 50,000 audit rows. The webhook outbox trigger is disabled for this bulk insert, because no webhook dispatcher runs
  in the harness.

## Virtual users

Employees (weights in `scenarios.ts`): open page 45% (page, space tree, comments and attachments in parallel), search
20%, home 10% (spaces, stale pages, open proposals), edit 8% (PATCH with `baseVersion`; on 409 it re-reads and retries
once; 40% of edits go to the first 10 editable pages of the tree, so employees compete), comment 6%, create page 4%,
upload TXT or PNG 3%, history and diff 2%, admin audit list 2% (admins only; other users fall back to search).

Agents call `tools/list` first and only use the tools that list returns. Mix: search 30, read_page 25,
get_page_tree 10, list_proposals 5, propose_edit 10 (reads the page first to get its version), add_comment 10,
propose_new_page 5, whoami 5.

Every cookie write sends `Origin` equal to the server origin, as the CSRF check requires.

## Metrics

- Per endpoint: count, RPS, p50, p90, p95, p99, max, errors by status, average response size.
- Kinds: read, write, search. Login is kept separate and is not part of the SLO.
- Error rate: network errors, 5xx and 4xx except 409. 409 is counted separately and excluded from the rate.
  MCP tool errors are reported as status 422.
- Process (in-process only): CPU percent of one core, RSS, event-loop delay (`perf_hooks.monitorEventLoopDelay`):
  per second and over the whole window.
- DB (embedded server): query and transaction wait and hold distributions are in `db.timings`.
  Each timeline entry samples the pool's total, idle and waiting counts. The older `poolWaitLb` is an estimate.
- PostgreSQL (embedded only): every second, `pg_stat_activity` (connections by state) and statements running longer
  than 200 ms with their text. `pg_stat_statements` is preloaded in the embedded cluster, so the report also lists
  statements by total time.

## SLO

| Check | Target |
| --- | --- |
| reads p95 | < 150 ms |
| reads p99 | < 400 ms |
| writes p95 | < 300 ms |
| search p95 | < 300 ms |
| error rate | < 0.1 % (409 excluded) |
| event loop p99 | < 50 ms (in-process only; reported as n/a with `--external`) |

## Caveats

- **Client and server share one Node process** in embedded and `--no-seed` modes. The load generator's own work
  (JSON parsing, the 40+ concurrent sockets) adds to event-loop delay and to latency. The report says so. For numbers
  that are not affected, start the server in its own process and use `--external`.
- The default embedded run needs `pg_ctl` and `initdb` from `@embedded-postgres/windows-x64`. Postgres refuses to run
  as Administrator; run from a non-elevated shell. `pg_ctl` drops privileges, the same approach as
  `test/postgres.concurrency.test.ts`.
- The background workers (webhook dispatcher, digest scheduler) are not started. The studio is not mounted.
- With `--stress` a request timeout of 30 s is counted as a failed request (status 0).
- `openDb` runs migrations on the target database. `--seed-only` refuses to reuse an existing `out/pgdata`.

## Тести продуктивності

Тести розділено на два проєкти vitest (`vitest.config.ts`):

- `npm test` (проєкт `unit`): коректність. Коди статусу, кількість запитів до БД, розміри відповідей, обсяг прочитаних
  рядків, результати. Виконується паралельно, як і раніше.
- `npm run test:perf` (проєкт `perf`): бюджети часу, затримки циклу подій (`monitorEventLoopDelay`) і приросту heap.
  Це файли `test/perf-*.test.ts`, які виконуються по одному (`fileParallelism: false`) з довшим таймаутом.
- `npm run test:all`: спочатку `npm test`, потім `npm run test:perf`.

Правило розміщення: будь-який бюджет часу, затримки циклу подій або heap пишеться лише в `test/perf-*.test.ts`. Решта
перевірок лишається в `unit`. Коли коректність і час вимірюються на одному робочому навантаженні, файл розбивається на
два: коректність у звичайному файлі, час у `perf-*`. Спільна фікстура лежить у `test/helpers/` (ім'я не закінчується на
`.test.ts`, тож vitest її не запускає).

Бюджети часу слід запускати на машині без інших важких процесів: під навантаженням від паралельних тестів вони не
відображають роботу коду. Повторні спроби (`retry`) для бюджетів не використовуються. Якщо бюджет змінюється, у коміті
вказують старе і нове значення та причину. Бюджет не послаблюють мовчки.

## Files

- `run.ts`: CLI, embedded PostgreSQL lifecycle, instrumented `Db`, the 1-second sampler, stress steps, exit code.
- `seed.ts`: dataset generator and embedded-PostgreSQL helpers (`pg_ctl`, `initdb`, `pg_stat_statements` preload).
- `scenarios.ts`: virtual users (employees, agents), HTTP and MCP helpers, the ramp/ready/window protocol.
- `report.ts`: percentiles, SLO evaluation, Markdown and JSON output, console table, saturation analysis.

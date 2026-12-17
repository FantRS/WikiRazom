/**
 * Load test for WikiRazom. Usage: npm run loadtest -- [flags]   (from server/). See README.md for modes and flags.
 *
 *   default          embedded PostgreSQL in a temp dir, seed, in-process server on 127.0.0.1, run, delete
 *   --seed-only      seed out/pgdata (kept), write out/accounts.json, stop PostgreSQL
 *   --no-seed        start out/pgdata with the existing data, in-process server, run
 *   --external URL   run against a server that is already running (needs --accounts); no server or DB metrics
 *   --stress         no pauses; concurrency steps 50,100,200,400 (--steps to change), one report with all steps
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay, performance, PerformanceObserver } from "node:perf_hooks";
import pg from "pg";
import { type Db, openDb, dbPoolStats, observePool } from "../../src/db.js";
import { startSemantic } from "../../src/semantic.js";
import { settingsFor } from "../../src/settings/index.js";
import { createStudio } from "../../src/studio.js";
import { buildApp } from "../../src/http.js";
import { setMarkdownPool } from "../../src/markdown.js";
import { setTextPool } from "../../src/text-ops.js";
import { markdownPoolFromEnv } from "../../src/workers/markdown-pool.js";
import { textPoolFromEnv } from "../../src/workers/text-pool.js";
import { seed as loadSeed } from "./random.js";
import { execFileSync, fork } from "node:child_process";
import { runStep, type StepPlan, type StepHooks, type StepOutcome } from "./scenarios.js";
import {
    type Fixture,
    ensureDir,
    fixturePath,
    pgDataExists,
    readFixture,
    SEED_DEFAULTS,
    seedDatabase,
    startEmbeddedPostgres,
    type PgInstance,
} from "./seed.js";
import {
    dist,
    evaluateSlo,
    findSaturation,
    printConsole,
    summarize,
    writeReport,
    type Dist,
    type FullReport,
    type RunMeta,
    type Sample,
    type SlowQuery,
    type StatementRow,
    type StepResult,
    type TimelinePoint,
} from "./report.js";

type ELHistogram = ReturnType<typeof monitorEventLoopDelay>;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(SCRIPT_DIR, "out");
/** The pool size openDb uses (PG_POOL_MAX, default 30 in db.ts). Used to estimate queueing for a connection. */
const POOL_MAX = Number(process.env.PG_POOL_MAX?.trim() || 30);
const SLOW_QUERY_MS = 200;

// ---- arguments ---------------------------------------------------------------------------------------------------------

interface Args {
    duration: number;
    durationExplicit: boolean;
    users: number;
    agents: number;
    think: number;
    ramp: number;
    stress: boolean;
    steps: number[];
    external?: string;
    accounts?: string;
    seedOnly: boolean;
    noSeed: boolean;
    help: boolean;
}

class UsageError extends Error {}

function parseArgs(argv: string[]): Args {
    const a: Args = {
        duration: 60, durationExplicit: false, users: 200, agents: 40, think: 1, ramp: 10,
        stress: false, steps: [50, 100, 200, 400], seedOnly: false, noSeed: false, help: false,
    };
    const num = (flag: string, v: string): number => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new UsageError(`${flag}: очікується число >= 0, отримано «${v}»`);
        return n;
    };
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i]!;
        const value = (): string => {
            const v = argv[++i];
            if (v === undefined) throw new UsageError(`${flag}: бракує значення`);
            return v;
        };
        switch (flag) {
            case "--duration": a.duration = num(flag, value()); a.durationExplicit = true; break;
            case "--users": a.users = Math.floor(num(flag, value())); break;
            case "--agents": a.agents = Math.floor(num(flag, value())); break;
            case "--think": a.think = num(flag, value()); break;
            case "--ramp": a.ramp = num(flag, value()); break;
            case "--stress": a.stress = true; break;
            case "--steps": a.steps = value().split(",").map((x) => Math.floor(num(flag, x.trim()))); break;
            case "--external": a.external = value().replace(/\/$/, ""); break;
            case "--accounts": a.accounts = value(); break;
            case "--seed-only": a.seedOnly = true; break;
            case "--no-seed": a.noSeed = true; break;
            case "--help":
            case "-h": a.help = true; break;
            default: throw new UsageError(`Невідомий прапорець: ${flag}`);
        }
    }
    if (a.external && a.seedOnly) throw new UsageError("--external і --seed-only несумісні: seed-only створює дані в локальній базі");
    if (a.seedOnly && a.noSeed) throw new UsageError("--seed-only і --no-seed несумісні");
    if (a.external && !a.accounts) throw new UsageError("--external потребує --accounts <файл> (створіть його командою --seed-only)");
    if (a.stress) {
        a.think = 0;
        if (!a.durationExplicit) a.duration = 30;
    }
    return a;
}

const USAGE = `Використання: npm run loadtest -- [прапорці]
  --duration <с>      тривалість вимірювання (типово 60; для --stress 30 на крок)
  --users <n>         віртуальні співробітники (типово 200)
  --agents <n>        агенти через MCP (типово 40)
  --think <f>         множник пауз: 1 = 1-4 с, 0 = без пауз (типово 1)
  --ramp <с>          розгін входу віртуальних користувачів (типово 10)
  --stress            без пауз; кроки --steps (типово 50,100,200,400); агентів = min(--agents, N/5)
  --external <URL>    працювати із запущеним сервером (потрібен --accounts); без метрик сервера і БД
  --accounts <файл>   accounts.json з --seed-only
  --seed-only         створити дані у out/pgdata і out/accounts.json, зупинити PostgreSQL
  --no-seed           використати наявні out/pgdata і out/accounts.json
`;

// ---- instrumented database handle ----------------------------------------------------------------------------------

/**
 * openDb does not expose its pg.Pool, so the harness wraps the Db handle. Every top-level call (query, one, tx) is
 * timed from call to completion, which includes waiting for a pool connection. Calls inside a transaction run on the
 * transaction's own connection and are not counted again.
 */
export class DbMeter {
    inflight = 0;
    private peak = 0;
    durations: number[] = [];

    /** Highest number of calls in flight since the previous call to takePeak (never below the current in-flight count). */
    takePeak(): number {
        const p = this.peak;
        this.peak = this.inflight;
        return p;
    }

    reset(): void {
        this.durations = [];
    }

    wrap(base: Db): Db {
        const timed = async <T>(fn: () => Promise<T>): Promise<T> => {
            this.inflight++;
            if (this.inflight > this.peak) this.peak = this.inflight;
            const t = performance.now();
            try {
                return await fn();
            } finally {
                this.inflight--;
                this.durations.push(performance.now() - t);
            }
        };
        return {
            pooled: base.pooled,
            query: <T = any>(sql: string, params?: unknown[]) => timed(() => base.query<T>(sql, params)),
            one: <T = any>(sql: string, params?: unknown[]) => timed(() => base.one<T>(sql, params)),
            tx: <T>(fn: (db: Db) => Promise<T>) => timed(() => base.tx(fn)),
            close: () => base.close(),
        };
    }
}

// ---- sampler --------------------------------------------------------------------------------------------------------

/**
 * Once a second: request throughput and p95 from the sink, process CPU and RSS, event-loop delay, DB calls in flight,
 * and (embedded only) pg_stat_activity counts plus statements running longer than SLOW_QUERY_MS.
 */
class Sampler {
    readonly timeline: TimelinePoint[] = [];
    readonly cpuPct: number[] = [];
    readonly rssMb: number[] = [];
    readonly slow = new Map<string, { seconds: number; maxMs: number }>();
    connMax: number | null = null;
    activeMax: number | null = null;
    idleInTxMax: number | null = null;
    private idx = 0;
    private from = 0;
    private last = 0;
    private prevCpu = process.cpuUsage();
    private timer?: NodeJS.Timeout;
    private busy = false;
    private gc?: PerformanceObserver;
    private gcTotal = 0;
    private gcMax = 0;

    constructor(
        private readonly sink: Sample[],
        private readonly meter: DbMeter | null,
        private readonly el: { sec: ELHistogram } | null,
        private readonly mon: pg.Client | null,
    ) {}

    start(at: number): void {
        this.idx = this.sink.length;
        this.from = at;
        this.last = at;
        this.prevCpu = process.cpuUsage();
        if (this.el) {
            this.gc = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    this.gcTotal += entry.duration;
                    this.gcMax = Math.max(this.gcMax, entry.duration);
                }
            });
            this.gc.observe({ entryTypes: ["gc"] });
        }
        this.timer = setInterval(() => void this.tick(), 1000);
    }

    async stop(): Promise<void> {
        if (this.timer) clearInterval(this.timer);
        while (this.busy) await new Promise((r) => setTimeout(r, 20));
        this.gc?.disconnect();
        await this.tick();
    }

    get rssStart(): number | null {
        return this.rssMb[0] ?? null;
    }

    private async tick(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const now = Date.now();
            const elapsedS = Math.max(0.001, (now - this.last) / 1000);
            const gcMs = this.gc ? round1(this.gcTotal) : null;
            const gcMaxMs = this.gc ? round1(this.gcMax) : null;
            this.gcTotal = this.gcMax = 0;
            const fresh = this.sink.slice(this.idx).filter((s) => s.kind !== "login");
            this.idx = this.sink.length;
            this.last = now;
            const p95 = dist(fresh.map((s) => s.ms)).p95;
            const u = process.cpuUsage(this.prevCpu);
            this.prevCpu = process.cpuUsage();
            const cpu = Math.round(((u.user + u.system) / 1000 / (elapsedS * 1000)) * 1000) / 10;
            const rss = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;
            this.cpuPct.push(cpu);
            this.rssMb.push(rss);
            let elP99: number | null = null;
            let elMax: number | null = null;
            if (this.el) {
                elP99 = round1(this.el.sec.percentile(99) / 1e6);
                elMax = round1(this.el.sec.max / 1e6);
                this.el.sec.reset();
            }
            let dbInflight: number | null = null;
            let poolWait: number | null = null;
            if (this.meter) {
                const peak = this.meter.takePeak();
                dbInflight = peak;
                poolWait = Math.max(0, peak - POOL_MAX);
            }
            let pgActive: number | null = null;
            let pgIdle: number | null = null;
            if (this.mon) {
                const states = (await this.mon.query<{ state: string | null; n: number }>(
                    `SELECT state, count(*)::int AS n FROM pg_stat_activity
                     WHERE datname = current_database() AND pid <> pg_backend_pid() GROUP BY state`,
                )).rows;
                const n = (s: string) => states.find((r) => r.state === s)?.n ?? 0;
                const total = states.reduce((acc, r) => acc + r.n, 0);
                pgActive = n("active");
                pgIdle = n("idle in transaction");
                this.connMax = Math.max(this.connMax ?? 0, total);
                this.activeMax = Math.max(this.activeMax ?? 0, pgActive);
                this.idleInTxMax = Math.max(this.idleInTxMax ?? 0, pgIdle);
                const long = (await this.mon.query<{ q: string; ms: number }>(
                    `SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 300) AS q,
                            (extract(epoch FROM now() - query_start) * 1000)::float8 AS ms
                     FROM pg_stat_activity
                     WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active'
                       AND now() - query_start > interval '${SLOW_QUERY_MS} milliseconds'`,
                )).rows;
                for (const row of long) {
                    if (/pg_stat_(activity|statements)/.test(row.q)) continue;
                    const e = this.slow.get(row.q) ?? { seconds: 0, maxMs: 0 };
                    e.seconds++;
                    e.maxMs = Math.max(e.maxMs, Math.round(row.ms));
                    this.slow.set(row.q, e);
                }
            }
            const errors = fresh.filter((s) => s.failed).length;
            this.timeline.push({
                t: Math.round((now - this.from) / 1000),
                rps: Math.round(fresh.length / elapsedS),
                errors,
                p95,
                cpuPct: cpu,
                rssMb: rss,
                elP99Ms: elP99,
                elMaxMs: elMax,
                gcMs,
                gcMaxMs,
                pgActive,
                pgIdleInTx: pgIdle,
                dbInflight,
                pool: dbPoolStats(),
                poolWaitLb: poolWait,
            });
        } catch {
            // A failed sample must not stop the run; the gap shows up in the timeline.
        } finally {
            this.busy = false;
        }
    }
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

// ---- environment ----------------------------------------------------------------------------------------------------

interface Env {
    baseUrl: string;
    fixture: Fixture;
    meter: DbMeter | null;
    el: ELHistogram | null;
    mon: pg.Client | null;
    pgUrl: string | null;
}

const split = process.env.WIKI_LOAD_SPLIT === "1";
function isolatedStep(plan: StepPlan, hooks: StepHooks): Promise<StepOutcome> {
    return new Promise((resolve, reject) => {
        const child = fork(new URL("./client.ts", import.meta.url), [], { execArgv: ["--import", "tsx"] });
        let result: Omit<StepOutcome, "samples"> | undefined;
        child.on("message", (msg: { start?: number; end?: number; samples?: Sample[]; result?: typeof result }) => {
            if (msg.start) hooks.onWindowStart(msg.start);
            if (msg.end) hooks.onWindowEnd(msg.end);
            if (msg.samples) for (const sample of msg.samples) plan.sink.push(sample);
            if (msg.result) result = msg.result;
        });
        child.once("error", reject);
        child.once("close", code => {
            if (code === 0 && result) resolve({ ...result, samples: plan.sink });
            else reject(new Error("Генератор завершився без результату (" + code + ")"));
        });
        child.send(plan);
    });
}

async function measureStep(env: Env, label: string, users: number, agents: number, think: number, args: Args, durationS: number): Promise<StepResult> {
    const sink: Sample[] = [];
    const elSec = env.el ? monitorEventLoopDelay({ resolution: 10 }) : null;
    const elAll = env.el ? monitorEventLoopDelay({ resolution: 10 }) : null;
    const sampler = new Sampler(sink, env.meter, elSec ? { sec: elSec } : null, env.mon);
    let startedAt = "";
    let pgStatementsOk = false;
    const warmupS = Number(process.env.WIKI_LOAD_WARMUP ?? 0);
    if (!Number.isInteger(warmupS) || warmupS < 0 || warmupS > 600) throw Error("WIKI_LOAD_WARMUP має бути від 0 до 600 секунд");
    const plan: StepPlan = {
        warmupMs: warmupS * 1000,
        baseUrl: env.baseUrl,
        users,
        agents,
        think,
        rampMs: args.ramp * 1000,
        durationMs: durationS * 1000,
        fixture: env.fixture,
        sink,
    };
    const timings: Record<string, number[]> = {};
    const outcome = await (split ? isolatedStep : runStep)(plan, {
        onWindowStart(at) {
            startedAt = new Date(at).toISOString();
            env.meter?.reset();
            if (env.meter) observePool((name, ms) => (timings[name] ??= []).push(ms));
            elSec?.enable();
            elAll?.enable();
            sampler.start(at);
            if (env.mon) {
                void env.mon
                    .query("SELECT pg_stat_statements_reset()")
                    .then(() => (pgStatementsOk = true))
                    .catch(() => (pgStatementsOk = false));
            }
        },
        onWindowEnd() {
            observePool();
            elSec?.disable();
            elAll?.disable();
        },
    });
    await sampler.stop();

    const windowMs = outcome.measureTo - outcome.measureFrom;
    const inWindow = sink.filter((s) => s.at >= outcome.measureFrom && s.at < outcome.measureTo);
    const sum = summarize(inWindow, windowMs);
    const warmup = warmupS ? summarize(sink.filter(s => s.at >= outcome.warmupFrom && s.at < outcome.measureFrom),
        outcome.measureFrom - outcome.warmupFrom).overall : undefined;

    let eventLoop: StepResult["eventLoop"] = null;
    if (elAll) {
        eventLoop = {
            mean: round1(elAll.mean / 1e6),
            p50: round1(elAll.percentile(50) / 1e6),
            p99: round1(elAll.percentile(99) / 1e6),
            max: round1(elAll.max / 1e6),
        };
    }
    const processStats: StepResult["process"] = env.el
        ? {
              cpuPctAvg: sampler.cpuPct.length ? round1(sampler.cpuPct.reduce((a, b) => a + b, 0) / sampler.cpuPct.length) : null,
              rssMbStart: sampler.rssMb[0] ?? null,
              rssMbEnd: sampler.rssMb[sampler.rssMb.length - 1] ?? null,
              rssMbMax: sampler.rssMb.length ? Math.max(...sampler.rssMb) : null,
          }
        : null;
    let dbStats: StepResult["db"] = null;
    if (env.meter) {
        const d: Dist = dist(env.meter.durations);
        dbStats = {
            calls: env.meter.durations.length,
            dist: d,
            inflightPeak: Math.max(0, ...sampler.timeline.map((t) => t.dbInflight ?? 0)) || null,
            timings: Object.fromEntries(Object.entries(timings).map(([name, data]) => [name, dist(data)])),
            poolMax: POOL_MAX,
            poolWaitLbPeak: Math.max(0, ...sampler.timeline.map((t) => t.poolWaitLb ?? 0)),
        };
    }
    let pgStats: StepResult["pg"] = null;
    if (env.mon) {
        const slowQueries: SlowQuery[] = [...sampler.slow.entries()]
            .map(([query, v]) => ({ query, seconds: v.seconds, maxMs: v.maxMs }))
            .sort((a, b) => b.seconds - a.seconds)
            .slice(0, 10);
        let statements: StatementRow[] | null = null;
        if (pgStatementsOk) {
            try {
                const rows = (await env.mon.query<{ q: string; calls: number; mean_ms: number; max_ms: number; total_ms: number }>(
                    `SELECT left(regexp_replace(s.query, '\\s+', ' ', 'g'), 220) AS q, s.calls::int AS calls,
                            s.mean_exec_time::float8 AS mean_ms, s.max_exec_time::float8 AS max_ms, s.total_exec_time::float8 AS total_ms
                     FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid
                     WHERE d.datname = current_database() AND s.query NOT ILIKE '%pg_stat_%'
                     ORDER BY s.total_exec_time DESC LIMIT 12`,
                )).rows;
                statements = rows.map((r) => ({ query: r.q, calls: r.calls, meanMs: round1(r.mean_ms), maxMs: round1(r.max_ms), totalMs: Math.round(r.total_ms) }));
            } catch {
                statements = null;
            }
        }
        pgStats = {
            connectionsMax: sampler.connMax,
            activeMax: sampler.activeMax,
            idleInTxMax: sampler.idleInTxMax,
            slowQueries,
            statements,
        };
    }
    const slo = evaluateSlo(sum, eventLoop);
    return {
        label,
        startedAt,
        users,
        agents,
        think,
        rampS: args.ramp,
        measuredS: round1(windowMs / 1000),
        warmup, warmupS,
        failedVirtualUsers: outcome.failedVirtualUsers,
        overall: sum.overall,
        kinds: sum.kinds,
        login: { ...dist(sink.filter((x) => x.kind === "login").map((x) => x.ms)), errors: sink.filter((x) => x.kind === "login" && x.failed).length },
        endpoints: sum.endpoints,
        timeline: sampler.timeline,
        eventLoop,
        process: processStats,
        db: dbStats,
        pg: pgStats,
        slo: slo.checks,
        sloPass: slo.pass && outcome.failedVirtualUsers === 0 && !warmup?.errors,
    };
}

// ---- main -----------------------------------------------------------------------------------------------------------

function revision(): string {
    const sha = process.env.GITHUB_SHA;
    if (sha && /^[0-9a-f]{40}$/i.test(sha)) return sha;
    try {
        const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
        const head = git("rev-parse", "HEAD");
        return head + (git("status", "--porcelain", "--untracked-files=no") ? "+dirty" : "");
    } catch {
        return "unknown";
    }
}

async function main(): Promise<number> {
    const startedAt = new Date().toISOString();
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log(USAGE);
        return 0;
    }
    const cmd = `npm run loadtest -- ${process.argv.slice(2).join(" ")}`.trim();
    const steps: StepResult[] = [];
    const notes = [
        `Node ${process.version}, ${process.platform}/${process.arch}, seed ${loadSeed ?? "random"}, git ${revision()}`,
        split ? "Генератор запущено в окремому процесі." : "Клієнт і сервер працюють в одному процесі Node: CPU і затримки включають роботу клієнта. Для чистих чисел запускайте сервер окремо і використовуйте --external.",
        "Фонові воркери (вебхуки, розсилка дайджесту) не запущені; pool.waiting виміряно раз на секунду, poolWaitLb є оцінкою.",
        "MCP-помилки інструментів позначено статусом 422 (HTTP 200 з isError або JSON-RPC error).",
    ];
    const cleanup: (() => void)[] = [];
    const onSignal = () => {
        for (const fn of cleanup.reverse()) {
            try {
                fn();
            } catch {
                // best effort on interrupt
            }
        }
        process.exit(130);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);

    const stepsPlan: { label: string; users: number; agents: number; think: number; durationS: number }[] = args.stress
        ? args.steps.map((n) => ({ label: `${n} користувачів`, users: n, agents: Math.min(args.agents, Math.ceil(n / 5)), think: 0, durationS: args.duration }))
        : [{ label: `${args.users} користувачів + ${args.agents} агентів`, users: args.users, agents: args.agents, think: args.think, durationS: args.duration }];

    let mode: RunMeta["mode"] = args.stress ? "stress" : "embedded";
    let target = "";
    let dataset: Record<string, number> | null = null;
    const run = async (env: Env) => {
        for (const sp of stepsPlan) {
            console.log(`Крок: ${sp.label}, вимірювання ${sp.durationS} с, розгін ${args.ramp} с ...`);
            const st = await measureStep(env, sp.label, sp.users, sp.agents, sp.think, args, sp.durationS);
            steps.push(st);
            console.log(`  готово: RPS ${st.overall.rps}, p95 ${st.overall.p95} мс, SLO ${st.sloPass ? "PASS" : "FAIL"}`);
        }
    };

    if (args.external) {
        mode = "external";
        target = args.external;
        const fixture = readFixture(args.accounts!);
        dataset = fixture.counts;
        ensureDir(OUT_DIR);
        const env: Env = { baseUrl: args.external, fixture, meter: null, el: null, mon: null, pgUrl: null };
        await run(env);
    } else {
        // Embedded PostgreSQL: a temp dir for a throwaway run, out/pgdata for --seed-only and --no-seed.
        const persistent = args.seedOnly || args.noSeed;
        ensureDir(OUT_DIR);
        const scratch = persistent ? OUT_DIR : mkdtempSync(join(tmpdir(), "wrz-load-"));
        const dataDir = persistent ? join(OUT_DIR, "pgdata") : join(scratch, "data");
        if (args.seedOnly && pgDataExists(dataDir)) throw new UsageError(`${dataDir} уже існує: видаліть його, щоб створити дані заново`);
        if (args.noSeed && !pgDataExists(dataDir)) throw new UsageError(`${dataDir} не знайдено: спершу запустіть --seed-only`);
        if (!persistent) cleanup.push(() => rmSync(scratch, { recursive: true, force: true }));

        console.log(args.noSeed ? "Запуск PostgreSQL з наявними даними..." : "Запуск вбудованого PostgreSQL...");
        const pgInst: PgInstance = await startEmbeddedPostgres(dataDir, scratch, !args.noSeed);
        cleanup.push(() => pgInst.stop());
        const adminUrl = `postgres://wrz:wrz@127.0.0.1:${pgInst.port}/postgres`;
        const dbUrl = `postgres://wrz:wrz@127.0.0.1:${pgInst.port}/wrz`;
        const admin = new pg.Client({ connectionString: adminUrl });
        await admin.connect();
        if (!args.noSeed) {
            await admin.query("CREATE DATABASE wrz");
            // Лише для нової тестової БД. На збірках без LZ4 залишаємо штатне стиснення.
            if (process.env.WIKI_LOAD_TOAST === "lz4") {
                const check = await admin.query(
                    "SELECT 'lz4' = ANY(enumvals) AS supported FROM pg_settings WHERE name = 'default_toast_compression'",
                );
                if (check.rows[0]?.supported) await admin.query("ALTER DATABASE wrz SET default_toast_compression = 'lz4'");
            }
        }
        await admin.end();
        const ext = new pg.Client({ connectionString: dbUrl });
        await ext.connect();
        const pgVersion = (await ext.query("SHOW server_version")).rows[0].server_version;
        const compression = (await ext.query("SHOW default_toast_compression")).rows[0].default_toast_compression;
        const ginLimit = (await ext.query("SHOW gin_pending_list_limit")).rows[0].gin_pending_list_limit;
        notes.push(`PostgreSQL ${pgVersion}, gin_pending_list_limit=${ginLimit}, default_toast_compression=${compression}`);
        console.log("PostgreSQL", pgVersion, "gin_pending_list_limit", ginLimit, "TOAST", compression);
        await ext.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
        await ext.end();

        const raw = await openDb({ url: dbUrl });
        cleanup.push(() => void raw.close());
        let fixture: Fixture;
        if (args.noSeed) {
            fixture = readFixture(fixturePath(OUT_DIR));
        } else {
            console.log("Наповнення даних (це займе кілька хвилин):");
            const t0 = Date.now();
            fixture = await seedDatabase(raw, SEED_DEFAULTS, (m) => console.log(m));
            console.log(`Наповнено за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
        }
        dataset = fixture.counts;
        if (args.seedOnly) {
            writeFileSync(fixturePath(OUT_DIR), JSON.stringify(fixture, null, 2), "utf8");
            await raw.close();
            pgInst.stop();
            cleanup.length = 0;
            console.log(`Дані створено: ${fixturePath(OUT_DIR)} (паролі тестових користувачів і токени агентів; out/ не потрапляє в git)`);
            console.log(`PostgreSQL зупинено. Щоб запустити сервер на цих даних: DATABASE_URL=${dbUrl} npm start`);
            console.log(`Далі: npm run loadtest -- --external http://127.0.0.1:3000 --accounts ${fixturePath(OUT_DIR)}`);
            return 0;
        }

        const meter = new DbMeter();
        const db = meter.wrap(raw);
        // The server normalizes Markdown on worker threads; the harness starts the same pool so the numbers match production.
        const markdownPool = markdownPoolFromEnv();
        setMarkdownPool(markdownPool);
        cleanup.push(() => void markdownPool?.close());
        // Line diffs and merges of large texts run on the same kind of workers as in production.
        const textPool = textPoolFromEnv();
        setTextPool(textPool);
        cleanup.push(() => void textPool?.close());
        const studio = await createStudio({ db, postgresUrl: dbUrl, dataDir: join(scratch, "studio") });
        cleanup.push(() => void studio.close());
        const closeSemantic = startSemantic(db);
        const app = await buildApp({ db, studio, logger: false });
        cleanup.push(() => void app.close());
        await app.listen({ host: "127.0.0.1", port: 0 });
        const addr = app.server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const baseUrl = `http://127.0.0.1:${port}`;
        target = baseUrl;
        console.log(`Сервер: ${baseUrl}, PostgreSQL: 127.0.0.1:${pgInst.port}`);
        const mon = new pg.Client({ connectionString: dbUrl });
        await mon.connect();
        cleanup.push(() => void mon.end());
        const el = monitorEventLoopDelay({ resolution: 10 });
        const env: Env = { baseUrl, fixture, meter, el, mon, pgUrl: dbUrl };
        await run(env);
        closeSemantic();
        settingsFor(db).close();
        settingsFor(raw).close();
        await app.close();
        await studio.close();
        await markdownPool?.close();
        await textPool?.close();
        await raw.close();
        await mon.end();
        pgInst.stop();
        cleanup.length = 0;
        if (!persistent) rmSync(scratch, { recursive: true, force: true });
    }

    const saturation = args.stress ? findSaturation(steps) : null;
    const rep: FullReport = {
        meta: {
            startedAt,
            command: cmd,
            mode,
            target,
            node: process.version,
            platform: `${platform()}`,
            cpus: cpus().length,
            dataset,
            notes,
        },
        steps,
        saturation,
    };
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const paths = writeReport(OUT_DIR, rep, stamp);
    printConsole(rep, paths);
    return steps.every((s) => s.sloPass) || args.stress ? 0 : 1;
}

main().then(
    (code) => {
        process.exit(code);
    },
    (err: unknown) => {
        if (err instanceof UsageError) {
            console.error(`${err.message}\n\n${USAGE}`);
            process.exitCode = 2;
            return;
        }
        console.error("Навантажувальний тест зупинено з помилкою:", err);
        process.exitCode = 1;
    },
);

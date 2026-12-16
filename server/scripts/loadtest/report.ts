/**
 * Turns raw request samples and sampler output into per-endpoint statistics, SLO verdicts, and the report files
 * (out/report-<timestamp>.md and .json) plus a compact console table.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Kind = "read" | "write" | "search" | "login";

/** One HTTP request (or one MCP tool call). `at` is the start time in epoch ms. */
export interface Sample {
    name: string;
    kind: Kind;
    status: number; // HTTP status, 0 for a network failure
    ms: number;
    at: number;
    bytes: number;
    /** Real failure: network error, 5xx, or 4xx other than 409. MCP isError results count as failures too. */
    failed: boolean;
    /** 409 (or a stale-version MCP error): expected under concurrent edits, excluded from the error rate. */
    conflict: boolean;
}

export interface Dist {
    count: number;
    mean: number | null;
    p50: number | null;
    p90: number | null;
    p95: number | null;
    p99: number | null;
    max: number | null;
}

export interface EndpointStat extends Dist {
    name: string;
    kind: Kind;
    rps: number;
    errors: number;
    conflicts: number;
    errorsByStatus: Record<string, number>;
    avgKb: number | null;
}

export interface TimelinePoint {
    t: number; // seconds since the measured window started
    rps: number;
    errors: number;
    p95: number | null;
    cpuPct: number | null; // process CPU, percent of one core
    rssMb: number | null;
    gcMs?: number | null;
    gcMaxMs?: number | null;
    elP99Ms: number | null;
    elMaxMs: number | null;
    pgActive: number | null;
    pgIdleInTx: number | null;
    dbInflight: number | null;
    pool?: { total: number; waiting: number; idle: number };
    poolWaitLb: number | null;
}

export interface SlowQuery {
    query: string;
    seconds: number; // how many 1-second samples saw it running longer than the threshold
    maxMs: number;
}

export interface StatementRow {
    query: string;
    calls: number;
    meanMs: number;
    maxMs: number;
    totalMs: number;
}

export interface SloCheck {
    name: string;
    target: string;
    actual: string;
    pass: boolean | null; // null = not measured in this mode
}

export interface StepResult {
    label: string;
    startedAt: string;
    users: number;
    agents: number;
    think: number;
    rampS: number;
    measuredS: number;
    warmupS?: number;
    warmup?: StepResult["overall"];
    failedVirtualUsers: number;
    overall: Dist & { rps: number; requests: number; errors: number; conflicts: number; errorRate: number | null };
    kinds: Record<"read" | "write" | "search", Dist & { rps: number; errorRate: number | null }>;
    login: Dist & { errors: number };
    endpoints: EndpointStat[];
    timeline: TimelinePoint[];
    eventLoop: { mean: number | null; p50: number | null; p99: number | null; max: number | null } | null;
    process: { cpuPctAvg: number | null; rssMbStart: number | null; rssMbEnd: number | null; rssMbMax: number | null } | null;
    db: { calls: number; dist: Dist; inflightPeak: number | null; timings?: Record<string, Dist>; poolMax: number; poolWaitLbPeak: number | null } | null;
    pg: { connectionsMax: number | null; activeMax: number | null; idleInTxMax: number | null; slowQueries: SlowQuery[]; statements: StatementRow[] | null } | null;
    slo: SloCheck[];
    sloPass: boolean;
}

// ---- statistics -------------------------------------------------------------------------------------------------

const round = (n: number): number => Math.round(n * 100) / 100;

export function percentile(sorted: Float64Array, p: number): number {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx]!;
}

/** Latency distribution in ms. Empty input gives count 0 and nulls. */
export function dist(ms: readonly number[]): Dist {
    if (ms.length === 0) return { count: 0, mean: null, p50: null, p90: null, p95: null, p99: null, max: null };
    const s = Float64Array.from(ms).sort();
    let sum = 0;
    for (const v of s) sum += v;
    return {
        count: s.length,
        mean: round(sum / s.length),
        p50: round(percentile(s, 50)),
        p90: round(percentile(s, 90)),
        p95: round(percentile(s, 95)),
        p99: round(percentile(s, 99)),
        max: round(s[s.length - 1]!),
    };
}

const errorRateOf = (samples: readonly Sample[]): number | null => {
    const counted = samples.filter((s) => !s.conflict);
    if (counted.length === 0) return null;
    return counted.filter((s) => s.failed).length / counted.length;
};

export function endpointStats(samples: readonly Sample[], windowS: number): EndpointStat[] {
    const byName = new Map<string, Sample[]>();
    for (const s of samples) {
        if (s.kind === "login") continue;
        const list = byName.get(s.name) ?? [];
        list.push(s);
        byName.set(s.name, list);
    }
    const out: EndpointStat[] = [];
    for (const [name, list] of byName) {
        const errorsByStatus: Record<string, number> = {};
        for (const s of list) if (s.failed) errorsByStatus[String(s.status)] = (errorsByStatus[String(s.status)] ?? 0) + 1;
        const bytes = list.reduce((n, s) => n + s.bytes, 0);
        out.push({
            name,
            kind: list[0]!.kind,
            ...dist(list.map((s) => s.ms)),
            rps: round(list.length / windowS),
            errors: list.filter((s) => s.failed).length,
            conflicts: list.filter((s) => s.conflict).length,
            errorsByStatus,
            avgKb: list.length ? round(bytes / list.length / 1024) : null,
        });
    }
    return out.sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0));
}

/** Everything the report needs for one measured window. Login and the per-second timeline are kept separate. */
export function summarize(samples: readonly Sample[], windowMs: number) {
    const windowS = Math.max(0.001, windowMs / 1000);
    const work = samples.filter((s) => s.kind !== "login");
    const login = samples.filter((s) => s.kind === "login");
    const kindOf = (k: "read" | "write" | "search") => {
        const list = work.filter((s) => s.kind === k);
        return { ...dist(list.map((s) => s.ms)), rps: round(list.length / windowS), errorRate: errorRateOf(list) };
    };
    return {
        overall: {
            ...dist(work.map((s) => s.ms)),
            rps: round(work.length / windowS),
            requests: work.length,
            errors: work.filter((s) => s.failed).length,
            conflicts: work.filter((s) => s.conflict).length,
            errorRate: errorRateOf(work),
        },
        kinds: { read: kindOf("read"), write: kindOf("write"), search: kindOf("search") },
        login: { ...dist(login.map((s) => s.ms)), errors: login.filter((s) => s.failed).length },
        endpoints: endpointStats(work, windowS),
    };
}

/** SLO from the task: reads p95<150 p99<400, writes and search p95<300, error rate <0.1% (409 excluded), event loop p99<50. */
export function evaluateSlo(sum: ReturnType<typeof summarize>, eventLoop: StepResult["eventLoop"]): { checks: SloCheck[]; pass: boolean } {
    const latency = (label: string, value: number | null, limit: number, target: string): SloCheck => ({
        name: label,
        target,
        actual: value === null ? "нема даних" : `${value} мс`,
        pass: value === null ? null : value < limit,
    });
    const checks: SloCheck[] = [
        latency("читання p95", sum.kinds.read.p95, 150, "< 150 мс"),
        latency("читання p99", sum.kinds.read.p99, 400, "< 400 мс"),
        latency("запис p95", sum.kinds.write.p95, 300, "< 300 мс"),
        latency("пошук p95", sum.kinds.search.p95, 300, "< 300 мс"),
    ];
    const er = sum.overall.errorRate;
    checks.push({
        name: "частка помилок",
        target: "< 0,1% (409 не враховано)",
        actual: er === null ? "нема даних" : `${(er * 100).toFixed(3)}%`,
        pass: er === null ? null : er < 0.001,
    });
    checks.push(
        eventLoop?.p99 === null || eventLoop === null
            ? { name: "event loop p99", target: "< 50 мс", actual: "не вимірювано (зовнішній сервер)", pass: null }
            : latency("event loop p99", eventLoop.p99, 50, "< 50 мс"),
    );
    // A check that could not be measured does not decide the verdict; a measured failure does.
    return { checks, pass: checks.every((c) => c.pass !== false) };
}

// ---- rendering ---------------------------------------------------------------------------------------------------

export interface RunMeta {
    startedAt: string;
    command: string;
    mode: "embedded" | "external" | "stress";
    target: string;
    node: string;
    platform: string;
    cpus: number;
    dataset: Record<string, number> | null;
    notes: string[];
}

export interface FullReport {
    meta: RunMeta;
    steps: StepResult[];
    /** Set for a stress run: first step in which an SLO check fails, and first step with <10% more throughput than before. */
    saturation: { firstSloFailStep: string | null; throughputPlateauStep: string | null; lastPassStep: string | null } | null;
}

const fmt = (v: number | null | undefined, unit = ""): string => (v === null || v === undefined ? "—" : `${v}${unit}`);

export function findSaturation(steps: StepResult[]): FullReport["saturation"] {
    if (steps.length < 2) return null;
    let firstFail: string | null = null;
    let plateau: string | null = null;
    let lastPass: string | null = null;
    for (let i = 0; i < steps.length; i++) {
        const st = steps[i]!;
        const pass = st.sloPass;
        if (pass && firstFail === null) lastPass = st.label;
        if (!pass && firstFail === null) firstFail = st.label;
        if (i > 0 && plateau === null && st.overall.rps < steps[i - 1]!.overall.rps * 1.1) plateau = st.label;
    }
    return { firstSloFailStep: firstFail, throughputPlateauStep: plateau, lastPassStep: lastPass };
}

export function renderMarkdown(rep: FullReport): string {
    const L: string[] = [];
    const m = rep.meta;
    L.push(`# Навантажувальний тест WikiRazom`, "");
    L.push(`- Запуск: ${m.startedAt}`, `- Режим: ${m.mode}`, `- Ціль: ${m.target}`, `- Команда: \`${m.command}\``);
    L.push(`- Середовище: ${m.platform}, Node ${m.node}, ядер: ${m.cpus}`);
    if (m.dataset) L.push(`- Набір даних: ${Object.entries(m.dataset).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    for (const n of m.notes) L.push(`- Примітка: ${n}`);
    L.push("");

    for (const st of rep.steps) {
        L.push(`## ${st.label}`, "");
        L.push(`Користувачі: ${st.users}, агенти: ${st.agents}, множник паузи: ${st.think}, розгін: ${st.rampS} с, вимірювання: ${st.measuredS} с, віртуальних користувачів з помилкою входу: ${st.failedVirtualUsers}.`, "");
        if (st.warmup) L.push(`Прогрів ${st.warmupS} с, запитів ${st.warmup.requests}, p95 ${st.warmup.p95} мс, помилок ${st.warmup.errors}, конфліктів ${st.warmup.conflicts}.`, "");
        L.push(`**Вердикт SLO: ${st.sloPass ? "PASS" : "FAIL"}**`, "");
        L.push("| Перевірка | Ціль | Факт | Результат |", "| --- | --- | --- | --- |");
        for (const c of st.slo) L.push(`| ${c.name} | ${c.target} | ${c.actual} | ${c.pass === null ? "н/д" : c.pass ? "PASS" : "FAIL"} |`);
        L.push("");
        const o = st.overall;
        L.push(`Усього запитів: ${o.requests}, RPS: ${o.rps}, p50 ${fmt(o.p50, " мс")}, p95 ${fmt(o.p95, " мс")}, p99 ${fmt(o.p99, " мс")}, max ${fmt(o.max, " мс")}, помилок: ${o.errors} (${o.errorRate === null ? "—" : (o.errorRate * 100).toFixed(3) + "%"}), 409: ${o.conflicts}. Вхід: ${st.login.count} входів, p95 ${fmt(st.login.p95, " мс")}, помилок ${st.login.errors}.`, "");
        L.push("### Ендпоінти (за p95, спадно)", "");
        L.push("| Ендпоінт | Тип | Кількість | RPS | p50 | p90 | p95 | p99 | max | Помилки | Середній розмір, КБ |", "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |");
        for (const e of st.endpoints) {
            const errs = Object.entries(e.errorsByStatus).map(([k, v]) => `${k}×${v}`).join(" ");
            L.push(`| ${e.name} | ${e.kind} | ${e.count} | ${e.rps} | ${fmt(e.p50)} | ${fmt(e.p90)} | ${fmt(e.p95)} | ${fmt(e.p99)} | ${fmt(e.max)} | ${errs || "0"}${e.conflicts ? ` (409×${e.conflicts})` : ""} | ${fmt(e.avgKb)} |`);
        }
        L.push("");
        L.push("### Сервер і пул з'єднань", "");
        if (st.eventLoop) L.push(`- Затримка event loop (мс): середня ${fmt(st.eventLoop.mean)}, p50 ${fmt(st.eventLoop.p50)}, p99 ${fmt(st.eventLoop.p99)}, max ${fmt(st.eventLoop.max)}.`);
        if (st.process) L.push(`- Процес: CPU середнє ${fmt(st.process.cpuPctAvg, "%")} від одного ядра; RSS на початку ${fmt(st.process.rssMbStart, " МБ")}, в кінці ${fmt(st.process.rssMbEnd, " МБ")}, макс. ${fmt(st.process.rssMbMax, " МБ")}.`);
        if (st.db?.timings) for (const [name,d] of Object.entries(st.db.timings)) L.push(`- ${name} p50 / p95 / p99 (мс) — ${d.p50} / ${d.p95} / ${d.p99}`);
        if (st.db) L.push(`- Виклики БД через обгортку: ${st.db.calls}, час (мс) p50 ${fmt(st.db.dist.p50)}, p95 ${fmt(st.db.dist.p95)}, p99 ${fmt(st.db.dist.p99)}, max ${fmt(st.db.dist.max)}. Одночасно в роботі (пік): ${fmt(st.db.inflightPeak)} при пулі ${st.db.poolMax}; оцінка черги до пулу (пік): ${fmt(st.db.poolWaitLbPeak)}.`);
        if (st.pg) L.push(`- PostgreSQL: з'єднань (пік) ${fmt(st.pg.connectionsMax)}, активних (пік) ${fmt(st.pg.activeMax)}, idle in transaction (пік) ${fmt(st.pg.idleInTxMax)}.`);
        L.push("");
        if (st.pg && st.pg.slowQueries.length) {
            L.push("### Повільні запити (pg_stat_activity, > 200 мс, вибірка раз на секунду)", "", "| Секунд | Макс., мс | Запит |", "| ---: | ---: | --- |");
            for (const q of st.pg.slowQueries) L.push(`| ${q.seconds} | ${q.maxMs} | \`${q.query.replace(/\|/g, "\\|")}\` |`);
            L.push("");
        }
        if (st.pg?.statements?.length) {
            L.push("### pg_stat_statements: найбільше сумарного часу", "", "| Викликів | Середній, мс | Макс., мс | Сумарно, мс | Запит |", "| ---: | ---: | ---: | ---: | --- |");
            for (const q of st.pg.statements) L.push(`| ${q.calls} | ${q.meanMs} | ${q.maxMs} | ${q.totalMs} | \`${q.query.replace(/\|/g, "\\|")}\` |`);
            L.push("");
        }
        if (st.timeline.length) {
            L.push("### Часовий ряд (кожна 5-та секунда)", "", "| с | RPS | p95, мс | CPU % | RSS МБ | EL p99 | EL max | GC сума / макс, мс | pg active | pg idle-tx | БД у роботі | оцінка черги | пул усього / вільні / чекають |", "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
            st.timeline.filter((_, i) => i % 5 === 0).forEach((t) => {
                L.push(`| ${t.t} | ${t.rps} | ${fmt(t.p95)} | ${fmt(t.cpuPct)} | ${fmt(t.rssMb)} | ${fmt(t.elP99Ms)} | ${fmt(t.elMaxMs)} | ${fmt(t.gcMs)} / ${fmt(t.gcMaxMs)} | ${fmt(t.pgActive)} | ${fmt(t.pgIdleInTx)} | ${fmt(t.dbInflight)} | ${fmt(t.poolWaitLb)} | ${t.pool ? [t.pool.total,t.pool.idle,t.pool.waiting].join("/") : "—"} |`);
            });
            L.push("");
        }
    }

    if (rep.saturation) {
        const s = rep.saturation;
        L.push("## Стрес: точка насичення", "");
        L.push("| Кроки | Користувачі | RPS | Читання p95 | Запис p95 | Пошук p95 | Помилки | EL p99 | БД у роботі (пік) | Вердикт |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
        for (const st of rep.steps) {
            L.push(`| ${st.label} | ${st.users} | ${st.overall.rps} | ${fmt(st.kinds.read.p95)} | ${fmt(st.kinds.write.p95)} | ${fmt(st.kinds.search.p95)} | ${st.overall.errorRate === null ? "—" : (st.overall.errorRate * 100).toFixed(2) + "%"} | ${fmt(st.eventLoop?.p99)} | ${fmt(st.db?.inflightPeak)} | ${st.sloPass ? "PASS" : "FAIL"} |`);
        }
        L.push("");
        L.push(`- Останній крок у межах SLO: ${s.lastPassStep ?? "жоден"}`);
        L.push(`- Перший крок з порушенням SLO: ${s.firstSloFailStep ?? "немає в межах тесту"}`);
        L.push(`- Плато пропускної здатності (приріст RPS < 10%): ${s.throughputPlateauStep ?? "немає в межах тесту"}`, "");
    }
    return L.join("\n");
}

export function writeReport(outDir: string, rep: FullReport, stamp: string): { md: string; json: string } {
    mkdirSync(outDir, { recursive: true });
    const md = join(outDir, `report-${stamp}.md`);
    const json = join(outDir, `report-${stamp}.json`);
    writeFileSync(md, renderMarkdown(rep), "utf8");
    writeFileSync(json, JSON.stringify(rep, null, 2), "utf8");
    return { md, json };
}

/** Compact console table: verdict, the 10 slowest endpoints by p95, and the saturation summary when present. */
export function printConsole(rep: FullReport, paths: { md: string; json: string }): void {
    const pad = (s: string | number | null | undefined, n: number, right = false) => {
        const t = s === null || s === undefined ? "—" : String(s);
        return right ? t.padStart(n) : t.padEnd(n);
    };
    for (const st of rep.steps) {
        console.log("");
        console.log(`== ${st.label}: ${st.users} користувачів, ${st.agents} агентів, множник паузи ${st.think}, ${st.measuredS} с ==`);
        console.log(`RPS ${st.overall.rps} · запитів ${st.overall.requests} · p50 ${fmt(st.overall.p50, " мс")} · p95 ${fmt(st.overall.p95, " мс")} · помилок ${st.overall.errors} (${st.overall.errorRate === null ? "—" : (st.overall.errorRate * 100).toFixed(3) + "%"}) · 409: ${st.overall.conflicts}`);
        console.log(`Топ-10 повільних ендпоінтів (за p95):`);
        console.log(`  ${pad("ендпоінт", 36)}${pad("тип", 8)}${pad("n", 7, true)}${pad("p95", 9, true)}${pad("p99", 9, true)}${pad("max", 9, true)}${pad("помилки", 10, true)}`);
        for (const e of st.endpoints.slice(0, 10)) {
            const errs = Object.values(e.errorsByStatus).reduce((a, b) => a + b, 0);
            console.log(`  ${pad(e.name, 36)}${pad(e.kind, 8)}${pad(e.count, 7, true)}${pad(e.p95, 9, true)}${pad(e.p99, 9, true)}${pad(e.max, 9, true)}${pad(errs, 10, true)}`);
        }
        console.log(`SLO: ${st.sloPass ? "PASS" : "FAIL"}`);
        for (const c of st.slo) console.log(`  ${pad(c.name, 18)}${pad(c.actual, 28)}${pad(c.pass === null ? "н/д" : c.pass ? "PASS" : "FAIL", 6)}(ціль ${c.target})`);
    }
    if (rep.saturation) {
        console.log("");
        console.log(`Точка насичення: останній крок у SLO = ${rep.saturation.lastPassStep ?? "жоден"}; перший порушений = ${rep.saturation.firstSloFailStep ?? "немає"}; плато RPS = ${rep.saturation.throughputPlateauStep ?? "немає"}`);
    }
    console.log("");
    console.log(`Звіт: ${paths.md}`);
    console.log(`JSON: ${paths.json}`);
}

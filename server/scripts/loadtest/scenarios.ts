/**
 * Virtual users. Employees log in with the session cookie and browse, search, edit and comment. Agents call the MCP
 * endpoint with their Bearer token. Setup requests (bootstrap, MCP handshake) are not recorded; only the mix is.
 *
 * Run protocol per step: VUs start staggered over the ramp (login, bootstrap) and report ready. When all are ready the
 * measured window opens, every VU is released, and the loops run for the duration. Samples that started before the
 * window are dropped by the caller.
 */
import { performance } from "node:perf_hooks";
import { makeContent, makePng, SEARCH_QUERIES, type Fixture } from "./seed.js";
import type { Kind, Sample } from "./report.js";

export interface StepPlan {
    baseUrl: string;
    users: number;
    agents: number;
    /** Scale factor for the pauses: 1 = 1-4 s for employees and 0.5-2 s for agents; 0 = no pause at all. */
    think: number;
    rampMs: number;
    durationMs: number;
    warmupMs?: number;
    fixture: Fixture;
    /** Shared array the VUs push into; the sampler reads it live. */
    sink: Sample[];
}

export interface StepHooks {
    onWindowStart(at: number): void;
    onWindowEnd(at: number): void;
}

export interface StepOutcome {
    samples: Sample[];
    warmupFrom: number;
    measureFrom: number;
    measureTo: number;
    failedVirtualUsers: number;
}

interface Ctx {
    baseUrl: string;
    origin: string;
    think: number;
    samples: Sample[];
    stopAt: number;
    png: Buffer[];
}

interface Node {
    id: string;
    spaceId: string;
    level: string;
}

const EDIT_LEVELS = new Set(["edit", "admin"]);
const COMMENT_LEVELS = new Set(["comment", "propose", "edit", "admin"]);
const PROPOSE_LEVELS = new Set(["propose", "edit", "admin"]);
const REQUEST_TIMEOUT_MS = 30_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
import { randomStream } from "./random.js";
const random = randomStream(1);
const rnd = (n: number): number => Math.floor(random() * n);
const pick = <T>(a: readonly T[]): T => a[rnd(a.length)]!;
const between = (min: number, max: number) => min + random() * (max - min);

// ---- HTTP -----------------------------------------------------------------------------------------------------------

interface ApiResult {
    status: number;
    json: any;
    bytes: number;
}

interface Call {
    method: "GET" | "POST" | "PATCH";
    path: string;
    cookie?: string;
    bearer?: string;
    json?: unknown;
    form?: FormData;
    /** Metric name and kind, or null for an unrecorded setup request. */
    rec: { name: string; kind: Kind } | null;
}

/** One HTTP call. Writes carry the Origin header (the server checks it for cookie writes). Records a sample unless rec is null. */
async function api(ctx: Ctx, c: Call): Promise<ApiResult> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (c.cookie) headers.Cookie = `wrz_session=${c.cookie}`;
    if (c.bearer) headers.Authorization = `Bearer ${c.bearer}`;
    if (c.method !== "GET") headers.Origin = ctx.origin;
    let body: BodyInit | undefined;
    if (c.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(c.json);
    } else if (c.form) {
        body = c.form;
    }
    const start = performance.now();
    const at = Date.now();
    let status = 0;
    let text = "";
    try {
        const res = await fetch(ctx.baseUrl + c.path, { method: c.method, headers, body, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        status = res.status;
        text = await res.text();
    } catch {
        status = 0;
    }
    const ms = performance.now() - start;
    let json: any = undefined;
    if (text && status !== 0) {
        try {
            json = JSON.parse(text);
        } catch {
            json = undefined; // HTML or plain text (for example a diff or an error page) is not parsed
        }
    }
    const bytes = Buffer.byteLength(text);
    if (c.rec) {
        const failed = status === 0 || status >= 500 || (status >= 400 && status !== 409);
        ctx.samples.push({ name: c.rec.name, kind: c.rec.kind, status, ms, at, bytes, failed, conflict: status === 409 });
    }
    return { status, json, bytes };
}

const ok = (r: ApiResult): boolean => r.status >= 200 && r.status < 300;

// ---- MCP ------------------------------------------------------------------------------------------------------------

interface McpResult {
    ok: boolean;
    text: string;
}

let rpcId = 1;

async function mcpRaw(ctx: Ctx, token: string, method: string, params: object, notification = false): Promise<any> {
    const body = JSON.stringify(notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: rpcId++, method, params });
    const res = await fetch(`${ctx.baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
}

/** tools/call over the stateless Streamable HTTP endpoint. Recorded under the tool name. */
async function mcpTool(ctx: Ctx, token: string, tool: string, args: object, kind: Kind): Promise<McpResult> {
    const start = performance.now();
    const at = Date.now();
    let status = 0;
    let rpcError = false;
    let isError = false;
    let text = "";
    let bytes = 0;
    try {
        const res = await fetch(`${ctx.baseUrl}/mcp`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name: tool, arguments: args } }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        status = res.status;
        const raw = await res.text();
        bytes = Buffer.byteLength(raw);
        const msg = raw ? JSON.parse(raw) : undefined;
        rpcError = msg?.error !== undefined;
        isError = msg?.result?.isError === true;
        text = msg?.result?.content?.[0]?.text ?? msg?.error?.message ?? "";
    } catch {
        status = 0;
    }
    const ms = performance.now() - start;
    const conflict = isError && text.includes("Перечитайте");
    const failed = status === 0 || status >= 500 || rpcError || (isError && !conflict);
    ctx.samples.push({ name: `MCP ${tool}`, kind, status: status === 200 && (rpcError || isError) ? 422 : status, ms, at, bytes, failed, conflict });
    return { ok: status === 200 && !rpcError && !isError, text };
}

// ---- pauses ---------------------------------------------------------------------------------------------------------

async function pause(ctx: Ctx, minMs: number, maxMs: number): Promise<void> {
    if (ctx.think <= 0) return;
    await sleep(between(minMs, maxMs) * ctx.think);
}

// ---- employees ------------------------------------------------------------------------------------------------------

interface Employee {
    cookie: string;
    isAdmin: boolean;
    spaces: { id: string; key: string; level: string }[];
    nodes: Node[];
    editable: Node[];
    commentable: Node[];
}

async function login(ctx: Ctx, u: Fixture["users"][number]): Promise<string | null> {
    const at = Date.now();
    const start = performance.now();
    let status = 0;
    let cookie: string | null = null;
    try {
        const res = await fetch(`${ctx.baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: ctx.origin, Accept: "application/json" },
            body: JSON.stringify({ email: u.email, password: u.password }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        status = res.status;
        cookie = res.headers.getSetCookie().map((c) => /wrz_session=([^;]+)/.exec(c)?.[1]).find(Boolean) ?? null;
        await res.arrayBuffer();
    } catch {
        status = 0;
    }
    ctx.samples.push({ name: "POST /api/auth/login", kind: "login", status, ms: performance.now() - start, at, bytes: 0, failed: !cookie, conflict: false });
    return cookie;
}

async function bootstrapEmployee(ctx: Ctx, cookie: string, isAdmin: boolean): Promise<Employee | null> {
    const spacesRes = await api(ctx, { method: "GET", path: "/api/spaces", cookie, rec: null });
    if (!ok(spacesRes)) return null;
    const readable = (spacesRes.json as { id: string; key: string; level: string }[]).filter((s) => s.level !== "none");
    const sample = [...readable].sort(() => random() - 0.5).slice(0, 5);
    const trees = await Promise.all(sample.map((s) => api(ctx, { method: "GET", path: `/api/spaces/${s.id}/tree`, cookie, rec: null })));
    const nodes: Node[] = [];
    trees.forEach((t, i) => {
        if (!ok(t)) return;
        for (const n of t.json as { id: string; level: string }[]) nodes.push({ id: n.id, spaceId: sample[i]!.id, level: n.level });
    });
    return {
        cookie,
        isAdmin,
        spaces: readable,
        nodes,
        editable: nodes.filter((n) => EDIT_LEVELS.has(n.level)),
        commentable: nodes.filter((n) => COMMENT_LEVELS.has(n.level)),
    };
}

/** Editing favours the first few editable nodes of the tree: several employees then compete for the same pages. */
function editTarget(e: Employee): Node {
    return random() < 0.4 ? pick(e.editable.slice(0, 10)) : pick(e.editable);
}

type EmployeeOp = "diagram" | "open" | "search" | "home" | "edit" | "comment" | "create" | "upload" | "history" | "audit";
const EMPLOYEE_MIX: [EmployeeOp, number][] = [
    ["diagram", 5], ["open", 40], ["search", 20], ["home", 10], ["edit", 8], ["comment", 6], ["create", 4], ["upload", 3], ["history", 2], ["audit", 2],
];

function chooseOp(e: Employee): EmployeeOp {
    const mix = EMPLOYEE_MIX.filter(([op]) => !(op === "audit" && !e.isAdmin));
    const total = mix.reduce((n, [, w]) => n + w, 0);
    let r = random() * total;
    for (const [op, w] of mix) {
        r -= w;
        if (r < 0) return op;
    }
    return "open";
}

async function runEmployeeOp(ctx: Ctx, e: Employee, op: EmployeeOp): Promise<void> {
    const c = e.cookie;
    // Fall back to a search when the operation needs a page this employee cannot use.
    const fallback = async () => api(ctx, { method: "GET", path: `/api/search?q=${encodeURIComponent(pick(SEARCH_QUERIES))}&limit=10`, cookie: c, rec: { name: "GET /api/search", kind: "search" } });
    switch (op) {
        case "diagram": {
            const candidates = e.spaces.filter(s => EDIT_LEVELS.has(s.level));
            if (!candidates.length) return void (await fallback());
            const target = pick(candidates);
            await api(ctx, {method:"POST", path:`/api/spaces/${target.id}/diagrams`, cookie:c,
                json:{name:"Схема під навантаженням",text:'node a process "Прийняти"\nnode b process "Перевірити"\nedge a -> b'},
                rec:{name:"POST /api/spaces/:id/diagrams",kind:"write"}});
            return;
        }
        case "open": {
            if (e.nodes.length === 0) return void (await fallback());
            const n = pick(e.nodes);
            // A browser requests the page, its space tree, comments and attachments in parallel.
            await Promise.all([
                api(ctx, { method: "GET", path: `/api/pages/${n.id}`, cookie: c, rec: { name: "GET /api/pages/:id", kind: "read" } }),
                api(ctx, { method: "GET", path: `/api/spaces/${n.spaceId}/tree`, cookie: c, rec: { name: "GET /api/spaces/:id/tree", kind: "read" } }),
                api(ctx, { method: "GET", path: `/api/pages/${n.id}/comments`, cookie: c, rec: { name: "GET /api/pages/:id/comments", kind: "read" } }),
                api(ctx, { method: "GET", path: `/api/pages/${n.id}/attachments`, cookie: c, rec: { name: "GET /api/pages/:id/attachments", kind: "read" } }),
            ]);
            return;
        }
        case "search": {
            const q = pick(SEARCH_QUERIES);
            const space = e.spaces.length && random() < 0.2 ? `&spaceId=${pick(e.spaces).id}` : "";
            await api(ctx, { method: "GET", path: `/api/search?q=${encodeURIComponent(q)}&limit=10${space}`, cookie: c, rec: { name: "GET /api/search", kind: "search" } });
            return;
        }
        case "home": {
            await Promise.all([
                api(ctx, { method: "GET", path: "/api/spaces", cookie: c, rec: { name: "GET /api/spaces", kind: "read" } }),
                api(ctx, { method: "GET", path: "/api/stale?limit=20", cookie: c, rec: { name: "GET /api/stale", kind: "read" } }),
                api(ctx, { method: "GET", path: "/api/proposals?status=open", cookie: c, rec: { name: "GET /api/proposals", kind: "read" } }),
            ]);
            return;
        }
        case "edit": {
            if (e.editable.length === 0) return void (await fallback());
            const n = editTarget(e);
            let page = await api(ctx, { method: "GET", path: `/api/pages/${n.id}`, cookie: c, rec: { name: "GET /api/pages/:id", kind: "read" } });
            for (let attempt = 0; attempt < 2 && ok(page); attempt++) {
                const cur = page.json as { version: number; contentMd: string };
                const body = cur.contentMd.length > 40_000 ? cur.contentMd.slice(0, 20_000) : cur.contentMd;
                const edited = await api(ctx, {
                    method: "PATCH",
                    path: `/api/pages/${n.id}`,
                    cookie: c,
                    json: { baseVersion: cur.version, contentMd: `${body}\n\n> Перевірено ${new Date().toISOString().slice(0, 10)}.`, message: "Правка під навантаженням" },
                    rec: { name: "PATCH /api/pages/:id", kind: "write" },
                });
                if (edited.status !== 409) return;
                // Someone saved first: read the new version and retry once, as the editor does.
                page = await api(ctx, { method: "GET", path: `/api/pages/${n.id}`, cookie: c, rec: { name: "GET /api/pages/:id", kind: "read" } });
            }
            return;
        }
        case "comment": {
            if (e.commentable.length === 0) return void (await fallback());
            const n = pick(e.commentable);
            await api(ctx, { method: "POST", path: `/api/pages/${n.id}/comments`, cookie: c, json: { body: `Уточніть, будь ласка, пункт про ${pick(SEARCH_QUERIES)}.` }, rec: { name: "POST /api/pages/:id/comments", kind: "write" } });
            return;
        }
        case "create": {
            if (e.editable.length === 0) return void (await fallback());
            const parent = pick(e.editable);
            const title = `Нотатка ${Date.now().toString(36)}`;
            const r = await api(ctx, {
                method: "POST",
                path: "/api/pages",
                cookie: c,
                json: { spaceId: parent.spaceId, parentId: parent.id, title, contentMd: makeContent(title, 1_500 + rnd(4_500)), message: "Створено під навантаженням" },
                rec: { name: "POST /api/pages", kind: "write" },
            });
            if (ok(r)) {
                const created = r.json as { id: string; spaceId: string; level: string };
                e.nodes.push({ id: created.id, spaceId: created.spaceId, level: created.level });
                e.editable.push({ id: created.id, spaceId: created.spaceId, level: created.level });
            }
            return;
        }
        case "upload": {
            if (e.editable.length === 0) return void (await fallback());
            const n = pick(e.editable);
            const form = new FormData();
            if(random()<0.6) form.append("file",new Blob(["Звіт проєкту\n".repeat(2048)],{type:"text/plain"}),"звіт.txt");
            else form.append("file", new Blob([new Uint8Array(pick(ctx.png))], { type: "image/png" }), `схема-${rnd(1_000_000)}.png`);
            await api(ctx, { method: "POST", path: `/api/pages/${n.id}/attachments`, cookie: c, form, rec: { name: "POST /api/pages/:id/attachments", kind: "write" } });
            return;
        }
        case "history": {
            if (e.nodes.length === 0) return void (await fallback());
            const n = pick(e.nodes);
            const revs = await api(ctx, { method: "GET", path: `/api/pages/${n.id}/revisions`, cookie: c, rec: { name: "GET /api/pages/:id/revisions", kind: "read" } });
            if (ok(revs) && Array.isArray(revs.json) && revs.json.length >= 2) {
                const [latest, prev] = revs.json as { version: number }[];
                await api(ctx, { method: "GET", path: `/api/pages/${n.id}/diff?from=${prev!.version}&to=${latest!.version}`, cookie: c, rec: { name: "GET /api/pages/:id/diff", kind: "read" } });
            }
            return;
        }
        case "audit": {
            await api(ctx, { method: "GET", path: "/api/admin/audit?limit=100", cookie: c, rec: { name: "GET /api/admin/audit", kind: "read" } });
            return;
        }
    }
}

async function employeeVU(ctx: Ctx, u: Fixture["users"][number], rampDelay: number, gate: Promise<void>, ready: () => void, failed: { n: number }): Promise<void> {
    await sleep(rampDelay);
    try {
        const cookie = await login(ctx, u);
        const emp = cookie ? await bootstrapEmployee(ctx, cookie, u.isAdmin) : null;
        if (!emp) {
            failed.n++;
            return;
        }
        ready();
        await gate;
        await pause(ctx, 0, 4_000);
        while (Date.now() < ctx.stopAt) {
            await runEmployeeOp(ctx, emp, chooseOp(emp));
            await pause(ctx, 1_000, 4_000);
        }
    } catch {
        failed.n++;
    } finally {
        ready(); // idempotent: an employee that failed early must not block the window
    }
}

// ---- agents ---------------------------------------------------------------------------------------------------------

interface AgentState {
    token: string;
    tools: Set<string>;
    nodes: Node[];
    spaces: { id: string }[];
}

type AgentOp = "search" | "read_page" | "get_page_tree" | "list_proposals" | "propose_edit" | "add_comment" | "propose_new_page" | "whoami";
const AGENT_MIX: [AgentOp, number, Kind][] = [
    ["search", 30, "search"],
    ["read_page", 25, "read"],
    ["get_page_tree", 10, "read"],
    ["list_proposals", 5, "read"],
    ["propose_edit", 10, "write"],
    ["add_comment", 10, "write"],
    ["propose_new_page", 5, "write"],
    ["whoami", 5, "read"],
];

async function runAgentOp(ctx: Ctx, a: AgentState, op: AgentOp, kind: Kind): Promise<void> {
    const t = a.token;
    switch (op) {
        case "search":
            await mcpTool(ctx, t, "search", { query: pick(SEARCH_QUERIES), limit: 10 }, kind);
            return;
        case "read_page":
            await mcpTool(ctx, t, "read_page", { pageId: pick(a.nodes).id }, kind);
            return;
        case "get_page_tree":
            await mcpTool(ctx, t, "get_page_tree", { spaceId: pick(a.spaces).id }, kind);
            return;
        case "list_proposals":
            await mcpTool(ctx, t, "list_proposals", { status: "open" }, kind);
            return;
        case "whoami":
            await mcpTool(ctx, t, "whoami", {}, kind);
            return;
        case "propose_edit": {
            const writable = a.nodes.filter((n) => PROPOSE_LEVELS.has(n.level));
            if (writable.length === 0) return;
            const n = pick(writable);
            // The proposal must carry the version the agent read, as an agent following the instructions does.
            const read = await mcpTool(ctx, t, "read_page", { pageId: n.id }, "read");
            if (!read.ok) return;
            const version = Number(/версія: (\d+)/.exec(read.text)?.[1] ?? 1);
            const content = read.text.split("\n\n---\n\n")[1] ?? "";
            await mcpTool(ctx, t, "propose_edit", { pageId: n.id, baseVersion: version, contentMd: `${content.slice(0, 30_000)}\n\nПропозиція агента: уточнено за джерелами.`, rationale: "Уточнено за результатами перевірки джерел." }, kind);
            return;
        }
        case "add_comment": {
            const commentable = a.nodes.filter((n) => COMMENT_LEVELS.has(n.level));
            if (commentable.length === 0) return;
            await mcpTool(ctx, t, "add_comment", { pageId: pick(commentable).id, body: `Перевірено джерело щодо ${pick(SEARCH_QUERIES)}.` }, kind);
            return;
        }
        case "propose_new_page": {
            const title = `Пропозиція ${Date.now().toString(36)}`;
            await mcpTool(ctx, t, "propose_new_page", { spaceId: pick(a.spaces).id, title, contentMd: makeContent(title, 1_500 + rnd(3_000)), rationale: "Бракує сторінки з цієї теми." }, kind);
            return;
        }
    }
}

async function agentVU(ctx: Ctx, token: string, rampDelay: number, gate: Promise<void>, ready: () => void, failed: { n: number }): Promise<void> {
    await sleep(rampDelay);
    try {
        const init = await mcpRaw(ctx, token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wikirazom-loadtest", version: "1.0.0" } });
        if (!init?.result) throw new Error("initialize failed");
        await mcpRaw(ctx, token, "notifications/initialized", {}, true);
        const listed = await mcpRaw(ctx, token, "tools/list", {});
        const tools = new Set<string>((listed?.result?.tools ?? []).map((t: { name: string }) => t.name));
        // Visible pages for the agent, through the REST API with the same Bearer token (setup, not recorded).
        const spacesRes = await api(ctx, { method: "GET", path: "/api/spaces", bearer: token, rec: null });
        if (!ok(spacesRes)) throw new Error("spaces failed");
        const spaces = (spacesRes.json as { id: string; level: string }[]).filter((s) => s.level !== "none").slice(0, 3);
        const trees = await Promise.all(spaces.map((s) => api(ctx, { method: "GET", path: `/api/spaces/${s.id}/tree`, bearer: token, rec: null })));
        const nodes: Node[] = [];
        trees.forEach((t, i) => {
            if (ok(t)) for (const n of t.json as { id: string; level: string }[]) nodes.push({ id: n.id, spaceId: spaces[i]!.id, level: n.level });
        });
        const agent: AgentState = { token, tools, nodes, spaces };
        ready();
        await gate;
        await pause(ctx, 0, 2_000);
        while (Date.now() < ctx.stopAt) {
            // Only operations the token may use, as tools/list reported them and the node list allows.
            const eligible = AGENT_MIX.filter(([op]) => {
                if (!tools.has(op)) return false;
                if (op === "propose_edit") return nodes.some((n) => PROPOSE_LEVELS.has(n.level));
                if (op === "add_comment") return nodes.some((n) => COMMENT_LEVELS.has(n.level));
                if (op === "read_page") return nodes.length > 0;
                if (op === "get_page_tree" || op === "propose_new_page") return spaces.length > 0;
                return true;
            });
            if (eligible.length === 0) break;
            const total = eligible.reduce((n, [, w]) => n + w, 0);
            let r = random() * total;
            let chosen = eligible[0]!;
            for (const item of eligible) {
                r -= item[1];
                if (r < 0) {
                    chosen = item;
                    break;
                }
            }
            await runAgentOp(ctx, agent, chosen[0], chosen[2]);
            await pause(ctx, 500, 2_000);
        }
    } catch {
        failed.n++;
    } finally {
        ready();
    }
}

// ---- step runner ----------------------------------------------------------------------------------------------------

/**
 * Runs one load step. Employees and agents start staggered over the ramp; the window opens when everyone is ready
 * (or the ready timeout passes) and lasts durationMs. Returns every recorded sample; the caller filters by window.
 */
export async function runStep(plan: StepPlan, hooks: StepHooks): Promise<StepOutcome> {
    const ctx: Ctx = { baseUrl: plan.baseUrl, origin: plan.baseUrl, think: plan.think, samples: plan.sink, stopAt: Number.POSITIVE_INFINITY, png: [0, 1, 2, 3].map((i) => makePng(i * 61)) };
    const failed = { n: 0 };
    const total = plan.users + plan.agents;
    let readyCount = 0;
    let markAllReady!: () => void;
    const allReady = new Promise<void>((r) => (markAllReady = r));
    let openGate!: () => void;
    const gate = new Promise<void>((r) => (openGate = r));
    const readyFor = (): (() => void) => {
        let done = false;
        return () => {
            if (done) return;
            done = true;
            if (++readyCount >= total) markAllReady();
        };
    };

    const vus: Promise<void>[] = [];
    const users = plan.fixture.users;
    for (let i = 0; i < plan.users; i++) {
        const delay = (i / total) * plan.rampMs;
        const u = users[i % users.length]!;
        vus.push(employeeVU(ctx, u, delay, gate, readyFor(), failed));
    }
    const tokens = plan.fixture.agents;
    for (let i = 0; i < plan.agents; i++) {
        const delay = ((plan.users + i) / total) * plan.rampMs;
        vus.push(agentVU(ctx, tokens[i % tokens.length]!.token, delay, gate, readyFor(), failed));
    }

    // Wait for readiness, with a cap so one stuck login cannot stall the run.
    await Promise.race([allReady, sleep(plan.rampMs + 120_000)]);
    const warmupFrom = Date.now();
    openGate();
    if (plan.warmupMs) await sleep(plan.warmupMs);
    const measureFrom = Date.now();
    ctx.stopAt = measureFrom + plan.durationMs;
    hooks.onWindowStart(measureFrom);
    await Promise.all(vus);
    const measureTo = Date.now();
    hooks.onWindowEnd(measureTo);
    return { samples: ctx.samples, warmupFrom, measureFrom, measureTo, failedVirtualUsers: failed.n };
}

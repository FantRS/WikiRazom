import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb, poolSettingsFromEnv } from "../src/db.js";
import { buildApp, loggedRequest, mcpCallCosts, RequestLogController, runtimeOptionsFromEnv } from "../src/http.js";
import { InFlightLimiter, TokenBuckets, WaitingLimiter } from "../src/runtime/metrics.js";

const ADMIN_EMAIL = "admin@runtime-http.test";
const ADMIN_PASSWORD = "admin-pass-123";

let db: Db;
let app: FastifyInstance;
let adminCookie: string;
let userCookie: string;
let agentToken: string;
let seq = 0;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [newId(), ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    app = await buildApp({ db });
    adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const email = `runtime-user-${++seq}@runtime-http.test`;
    const created = await app.inject({
        method: "POST",
        url: "/api/admin/users",
        headers: { cookie: adminCookie },
        payload: { email, name: "Співробітник", password: "password-123", isAdmin: false },
    });
    expect(created.statusCode).toBe(201);
    userCookie = await login(email, "password-123");
    agentToken = await makeAgentToken();
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

async function login(email: string, password: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    const match = /wrz_session=([^;]+)/.exec(String(res.headers["set-cookie"] ?? ""));
    return `wrz_session=${match?.[1] ?? ""}`;
}

async function makeAgentToken(instance: FastifyInstance = app, maxLevel: "read" | "edit" = "read"): Promise<string> {
    const agent = await instance.inject({ method: "POST", url: "/api/admin/agents", headers: { cookie: adminCookie }, payload: { name: `runtime-agent-${++seq}` } });
    expect(agent.statusCode).toBe(201);
    const tok = await instance.inject({
        method: "POST",
        url: `/api/admin/agents/${agent.json().id}/tokens`,
        headers: { cookie: adminCookie },
        payload: { name: "main", maxLevel },
    });
    expect(tok.statusCode).toBe(201);
    return tok.json().token as string;
}

describe("GET /api/admin/metrics", () => {
    it("reports event loop, pool, worker queue, limits and per-route latency to administrators", async () => {
        await app.inject({ method: "GET", url: "/api/health" });
        const res = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { cookie: adminCookie } });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(typeof body.uptimeSec).toBe("number");
        expect(body.rssMb).toBeGreaterThan(0);
        expect(body.averageCpuCores).toBeGreaterThanOrEqual(0);
        expect(body.appDiskFreeBytes).toBeGreaterThanOrEqual(0);
        expect(typeof body.eventLoop.p50Ms).toBe("number");
        expect(typeof body.eventLoop.p99Ms).toBe("number");
        expect(typeof body.eventLoop.maxMs).toBe("number");
        expect(body.db).toEqual({ mode: "pglite" });
        expect(body.markdownWorkers).toBeNull();
        expect(body.limits.agentMaxConcurrency).toBe(4);
        const health = body.routes.find((r: { route: string }) => r.route === "GET /api/health");
        expect(health.count).toBeGreaterThanOrEqual(1);
        expect(health.p95Ms).toBeGreaterThanOrEqual(0);
    });

    it("refuses ordinary employees and agents", async () => {
        const employee = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { cookie: userCookie } });
        expect(employee.statusCode).toBe(403);
        const agent = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { authorization: `Bearer ${agentToken}` } });
        expect(agent.statusCode).toBe(403);
    });

    it("refuses anonymous callers", async () => {
        const res = await app.inject({ method: "GET", url: "/api/admin/metrics" });
        expect(res.statusCode).toBe(401);
    });
});

describe("fairness limits", () => {
    it("caps one agent token's requests in flight and releases the slot afterwards", async () => {
        const limited = await buildApp({ db, runtime: { agentMaxConcurrency: 1 } });
        try {
            const token = await makeAgentToken(limited);
            const responses = await Promise.all(
                [1, 2, 3].map(() => limited.inject({ method: "GET", url: "/api/spaces", headers: { authorization: `Bearer ${token}` } })),
            );
            const codes = responses.map((r) => r.statusCode).sort();
            expect(codes).toContain(200);
            const refused = responses.find((r) => r.statusCode === 429);
            expect(refused).toBeDefined();
            expect(refused?.headers["retry-after"]).toBe("1");
            expect(refused?.json().error.code).toBe("rate_limited");

            const after = await limited.inject({ method: "GET", url: "/api/spaces", headers: { authorization: `Bearer ${token}` } });
            expect(after.statusCode).toBe(200);
        } finally {
            await limited.close();
        }
    });

    it("rate-limits expensive search per actor with Retry-After", async () => {
        const throttled = await buildApp({ db, runtime: { expensiveBurst: 2, expensivePerMinute: 1 } });
        try {
            const cookie = userCookie;
            const statuses: number[] = [];
            let last: { statusCode: number; headers: Record<string, unknown> } | undefined;
            for (let i = 0; i < 3; i++) {
                last = await throttled.inject({ method: "GET", url: "/api/search?q=тест", headers: { cookie } });
                statuses.push(last.statusCode);
            }
            expect(statuses.slice(0, 2).every((s) => s !== 429)).toBe(true);
            expect(statuses[2]).toBe(429);
            expect(Number(last?.headers["retry-after"])).toBeGreaterThanOrEqual(1);
            // Other endpoints are not part of the budget.
            const spaces = await throttled.inject({ method: "GET", url: "/api/spaces", headers: { cookie } });
            expect(spaces.statusCode).toBe(200);
        } finally {
            await throttled.close();
        }
    });

    it("charges the structure view and related pages to the expensive budget: the 21st call in a minute is 429", async () => {
        const cookie = adminCookie;
        const setup = await buildApp({ db });
        let spaceId = "";
        let pageId = "";
        try {
            spaceId = (await setup.inject({ method: "POST", url: "/api/spaces", headers: { cookie }, payload: { key: `EB${++seq}`, name: "Бюджет" } })).json().id;
            pageId = (await setup.inject({ method: "POST", url: "/api/pages", headers: { cookie }, payload: { spaceId, title: "Бюджет", contentMd: "Текст." } })).json().id;
        } finally {
            await setup.close();
        }
        // The budget is taken before the handler and is shared by the routes of one app, so each route gets its own app.
        for (const url of [`/api/spaces/${spaceId}/pages-meta`, `/api/pages/${pageId}/related`]) {
            const throttled = await buildApp({ db, runtime: { expensiveBurst: 20, expensivePerMinute: 1 } });
            try {
                const statuses: number[] = [];
                let last: { statusCode: number; headers: Record<string, unknown> } | undefined;
                for (let i = 0; i < 21; i++) {
                    last = await throttled.inject({ method: "GET", url, headers: { cookie } });
                    statuses.push(last.statusCode);
                }
                expect(statuses.slice(0, 20), url).toEqual(Array(20).fill(200));
                expect(statuses[20], url).toBe(429);
                expect(Number(last?.headers["retry-after"]), url).toBeGreaterThanOrEqual(1);
            } finally {
                await throttled.close();
            }
        }
    });

    it("token bucket refills over time and limits per key", () => {
        const buckets = new TokenBuckets(1, 60);
        const t0 = 1_000_000;
        expect(buckets.take("a", t0).ok).toBe(true);
        const refused = buckets.take("a", t0);
        expect(refused.ok).toBe(false);
        expect(buckets.take("b", t0).ok).toBe(true);
        expect(buckets.take("a", t0 + 1000).ok).toBe(true);
    });

    it("in-flight limiter counts per key", () => {
        const limiter = new InFlightLimiter(2);
        expect(limiter.tryAcquire("x")).toBe(true);
        expect(limiter.tryAcquire("x")).toBe(true);
        expect(limiter.tryAcquire("x")).toBe(false);
        expect(limiter.tryAcquire("y")).toBe(true);
        limiter.release("x");
        expect(limiter.tryAcquire("x")).toBe(true);
        expect(limiter.total()).toBe(3);
    });

    it("waiting limiter hands each slot to the caller that has waited longest", async () => {
        const limiter = new WaitingLimiter(1, 2_000);
        const first = await limiter.acquire("x");
        expect(first).not.toBeNull();
        // Two callers queue behind the first one; the slot passes from one to the next, in arrival order.
        const served: string[] = [];
        const second = limiter.acquire("x").then((release) => {
            served.push("second");
            return release;
        });
        const third = limiter.acquire("x").then((release) => {
            served.push("third");
            return release;
        });
        first?.();
        const secondRelease = await second;
        expect(served).toEqual(["second"]);
        secondRelease?.();
        const thirdRelease = await third;
        expect(served).toEqual(["second", "third"]);
        thirdRelease?.();
        expect(limiter.total()).toBe(0);
    });

    it("waiting limiter gives up after its wait and frees the place in line", async () => {
        const limiter = new WaitingLimiter(1, 30);
        const held = await limiter.acquire("y");
        expect(await limiter.acquire("y")).toBeNull();
        // A refused waiter leaves no trace: the slot is still held by the first caller only.
        expect(limiter.total()).toBe(1);
        held?.();
        const again = await limiter.acquire("y");
        expect(again).not.toBeNull();
        again?.();
        expect(limiter.total()).toBe(0);
    });

    it("reads its limits from the environment with sane defaults", () => {
        expect(runtimeOptionsFromEnv({})).toEqual({
            agentMaxConcurrency: 4,
            expensivePerMinute: 60,
            expensiveBurst: 20,
            attachmentMaxConcurrency: 3,
            attachmentMaxWaitMs: 10_000,
            attachmentDownloadConcurrency: 8,
            attachmentUploadsPerMinute: 120,
            attachmentUploadBurst: 40,
            agentWritesPerMinute: 60,
            agentWriteBurst: 30,
        });
        expect(runtimeOptionsFromEnv({ AGENT_MAX_CONCURRENCY: "2" }).agentMaxConcurrency).toBe(2);
        expect(() => runtimeOptionsFromEnv({ AGENT_MAX_CONCURRENCY: "0" })).toThrow();
        expect(runtimeOptionsFromEnv({ ATTACHMENT_MAX_CONCURRENCY: "1", AGENT_WRITE_BURST: "5" })).toMatchObject({
            attachmentMaxConcurrency: 1,
            agentWriteBurst: 5,
        });
    });

    it("takes several tokens at once or none, and says how long until they refill", () => {
        const buckets = new TokenBuckets(3, 60);
        const t0 = 2_000_000;
        expect(buckets.take("a", t0, 2).ok).toBe(true);
        // One token is left: two are refused, and the refusal takes nothing.
        expect(buckets.take("a", t0, 2)).toEqual({ ok: false, retryAfterSec: 1 });
        expect(buckets.take("a", t0, 1).ok).toBe(true);
        // A full minute refills the bucket to its capacity of three.
        expect(buckets.take("a", t0 + 60_000, 3).ok).toBe(true);
    });
});

describe("MCP calls are charged per call", () => {
    const search = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "search", arguments: { query: "тест" } } });
    const propose = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "propose_edit", arguments: {} } });

    it("counts every search and write call of a JSON-RPC batch, and no read call", () => {
        expect(mcpCallCosts(search(1))).toEqual({ expensive: 1, writes: 0 });
        expect(mcpCallCosts(propose(1))).toEqual({ expensive: 0, writes: 1 });
        expect(mcpCallCosts([search(1), search(2), propose(3), { jsonrpc: "2.0", id: 4, method: "tools/list" }])).toEqual({ expensive: 2, writes: 1 });
        expect(mcpCallCosts([{ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_page", arguments: {} } }])).toEqual({ expensive: 0, writes: 0 });
        expect(mcpCallCosts(undefined)).toEqual({ expensive: 0, writes: 0 });
        expect(mcpCallCosts("not a message")).toEqual({ expensive: 0, writes: 0 });
    });

    it("charges validate_content to the expensive budget too: each call looks up every page link", () => {
        const validate = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "validate_content", arguments: { contentMd: "[x](/p/x)" } } });
        expect(mcpCallCosts(validate(1))).toEqual({ expensive: 1, writes: 0 });
        expect(mcpCallCosts([validate(1), validate(2), search(3)])).toEqual({ expensive: 3, writes: 0 });
    });

    it("refuses a batch of searches larger than the burst, and charges a smaller batch in full", async () => {
        const throttled = await buildApp({ db, runtime: { expensiveBurst: 2, expensivePerMinute: 1 } });
        const base = await throttled.listen({ port: 0, host: "127.0.0.1" });
        try {
            const token = await makeAgentToken(throttled);
            const mcp = (body: unknown) =>
                fetch(`${base}/mcp`, {
                    method: "POST",
                    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
                    body: JSON.stringify(body),
                });

            // Three searches in one request cost three tokens against a burst of two: refused, nothing charged.
            const big = await mcp([search(1), search(2), search(3)]);
            expect(big.status).toBe(429);
            expect((await big.json()).error.code).toBe(-32000);

            // Two searches fit the burst and are answered one by one.
            const pair = await mcp([search(4), search(5)]);
            expect(pair.status).toBe(200);
            const replies = await pair.json();
            expect(Array.isArray(replies)).toBe(true);
            expect(replies).toHaveLength(2);

            // The burst is spent: a single search now has to wait.
            const single = await mcp(search(6));
            expect(single.status).toBe(429);
            expect(Number(single.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
        } finally {
            await throttled.close();
        }
    });

    it("charges write calls to the agent write budget and leaves reads alone", async () => {
        const limited = await buildApp({ db, runtime: { agentWriteBurst: 1, agentWritesPerMinute: 1 } });
        const base = await limited.listen({ port: 0, host: "127.0.0.1" });
        try {
            const token = await makeAgentToken(limited, "edit");
            const mcp = (body: unknown) =>
                fetch(`${base}/mcp`, {
                    method: "POST",
                    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
                    body: JSON.stringify(body),
                });
            const read = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_spaces", arguments: {} } });

            // Two writes against a burst of one: the whole batch is refused and no tool runs.
            expect((await mcp([propose(1), propose(2)])).status).toBe(429);
            // Reads cost nothing.
            for (let i = 0; i < 5; i++) expect((await mcp(read(10 + i))).status).toBe(200);
            // One write fits the burst; the next one has to wait.
            expect((await mcp(propose(3))).status).toBe(200);
            expect((await mcp(propose(4))).status).toBe(429);
        } finally {
            await limited.close();
        }
    });

    it("charges every REST write of an agent token, whatever its answer, and never a person's write", async () => {
        const limited = await buildApp({ db, runtime: { agentWriteBurst: 1, agentWritesPerMinute: 1 } });
        try {
            const token = await makeAgentToken(limited);
            const write = () => limited.inject({ method: "POST", url: "/api/pages", headers: { authorization: `Bearer ${token}` }, payload: {} });
            expect((await write()).statusCode).not.toBe(429);
            const second = await write();
            expect(second.statusCode).toBe(429);
            expect(second.json().error.code).toBe("rate_limited");
            expect(Number(second.headers["retry-after"])).toBeGreaterThanOrEqual(1);
            // Reads by the same agent are not writes.
            const read = await limited.inject({ method: "GET", url: "/api/spaces", headers: { authorization: `Bearer ${token}` } });
            expect(read.statusCode).toBe(200);
        } finally {
            await limited.close();
        }
    });
});

describe("request logging", () => {
    /** A log sink whose calls are recorded: the request log lines go to these functions. */
    const sink = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
    const reply = (statusCode: number, elapsedTime: number) => ({ statusCode, elapsedTime, log: sink() });
    const request = () => ({ log: sink() });

    it("writes no line for a request that succeeded quickly, and no line for its arrival", () => {
        const controller = new RequestLogController();
        const req = request();
        const rep = reply(200, 12);
        controller.incomingRequest(req as unknown as FastifyRequest, rep as unknown as FastifyReply);
        controller.requestCompleted(null, req as unknown as FastifyRequest, rep as unknown as FastifyReply);
        expect(req.log.info).not.toHaveBeenCalled();
        expect(rep.log.info).not.toHaveBeenCalled();
        expect(rep.log.error).not.toHaveBeenCalled();
    });

    it("keeps failed requests and slow ones", () => {
        const controller = new RequestLogController();
        // A request that ended with an error is logged at error level.
        const errored = reply(500, 3);
        controller.requestCompleted(new Error("збій"), request() as unknown as FastifyRequest, errored as unknown as FastifyReply);
        expect(errored.log.error).toHaveBeenCalledTimes(1);

        // A 500 without an error object still gets its completion line.
        const failed = reply(500, 3);
        controller.requestCompleted(null, request() as unknown as FastifyRequest, failed as unknown as FastifyReply);
        expect(failed.log.info).toHaveBeenCalledTimes(1);

        const slow = reply(200, 2500);
        controller.requestCompleted(null, request() as unknown as FastifyRequest, slow as unknown as FastifyReply);
        expect(slow.log.info).toHaveBeenCalledTimes(1);
    });

    it("keeps the query string, where search text is sent, out of request log lines", () => {
        const fields = loggedRequest({ method: "GET", url: "/api/search?q=Петренко-клієнт", ip: "10.0.0.5", socket: { remotePort: 4242 } });
        expect(fields).toEqual({ method: "GET", url: "/api/search", host: undefined, remoteAddress: "10.0.0.5", remotePort: 4242 });
        expect(JSON.stringify(fields)).not.toContain("Петренко");
    });
});

describe("database pool", () => {
    it("sizes the pool and sets timeouts from the environment", () => {
        expect(poolSettingsFromEnv({})).toEqual({
            max: 30,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
            statementTimeoutMs: 15_000,
            applicationName: "wikirazom",
        });
        const tiny = poolSettingsFromEnv({ PG_POOL_MAX: "1", PG_IDLE_TIMEOUT_MS: "1000", PG_STATEMENT_TIMEOUT_MS: "250" });
        expect(tiny.max).toBe(1);
        expect(tiny.idleTimeoutMillis).toBe(1000);
        expect(tiny.statementTimeoutMs).toBe(250);
        expect(() => poolSettingsFromEnv({ PG_POOL_MAX: "0" })).toThrow();
    });

    it("turns a connection wait that times out into 503 instead of a 500 or a hang", async () => {
        const saturated = failingDb(new Error("timeout exceeded when trying to connect"));
        const broken = await buildApp({ db: saturated });
        try {
            const res = await broken.inject({ method: "GET", url: "/api/spaces", headers: { authorization: "Bearer wrz_unknown-token" } });
            expect(res.statusCode).toBe(503);
            expect(res.headers["retry-after"]).toBe("2");
            expect(res.json()).toEqual({ error: { code: "overloaded", message: "Сервер перевантажений" } });
        } finally {
            await broken.close();
        }
    });

    it("turns a statement that hits statement_timeout into 503", async () => {
        const slow = failingDb(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }));
        const broken = await buildApp({ db: slow });
        try {
            const res = await broken.inject({ method: "GET", url: "/api/spaces", headers: { authorization: "Bearer wrz_unknown-token" } });
            expect(res.statusCode).toBe(503);
            expect(res.json().error.code).toBe("overloaded");
        } finally {
            await broken.close();
        }
    });
});

describe("HTTP server timeouts", () => {
    it("keeps idle connections for 72 s and allows 75 s for headers", () => {
        expect(app.server.keepAliveTimeout).toBe(72_000);
        expect(app.server.headersTimeout).toBe(75_000);
    });
});

/** A Db whose every call fails the way an exhausted pool or a cancelled statement does. */
function failingDb(error: Error): Db {
    const fail = async (): Promise<never> => {
        throw error;
    };
    const self: Db = { query: fail, one: fail, tx: fail, close: async () => undefined };
    return self;
}

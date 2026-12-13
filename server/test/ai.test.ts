import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth.js";
import { logUpstreamFailure, readMessageStream, SseParser } from "../src/ai.js";
import { AI_WRITE_TEXT_MAX } from "../../web/src/ai/client.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { registerAiRoutes } from "../src/routes/ai.js";
import { createServices } from "../src/services.js";

// ---- fake Anthropic upstream -----------------------------------------------------------

type Mode = "stream" | "hang" | "sse-error" | "unauthorized" | "rate-limited" | "server-error";

interface Recorded {
    headers: IncomingMessage["headers"];
    body: { model: string; max_tokens: number; stream: boolean; system: string; messages: { role: string; content: string }[] };
}

interface Upstream {
    url: string;
    mode: Mode;
    /** The answer text the fake streams back. */
    replyText: string;
    /** The stop_reason the fake reports in message_delta ("end_turn" for a complete answer, "max_tokens" for a cut-off one). */
    stopReason: string;
    requests: Recorded[];
    /** Hanging connections whose client went away (the upstream saw the socket close). */
    abandoned: number;
    close(): Promise<void>;
}

const sseFrame = (event: string, data: unknown): string => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;

function startFrames(model: string): string[] {
    return [
        sseFrame("message_start", { type: "message_start", message: { id: "msg_1", model, usage: { input_tokens: 123, output_tokens: 1 } } }),
        ": keep-alive comment\r\n\r\n",
        sseFrame("ping", { type: "ping" }),
        sseFrame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ];
}

function answerFrames(model: string, text: string, stopReason = "end_turn"): string[] {
    // Three deltas, cut at character positions, so multi-byte Cyrillic characters are split across chunks too.
    const cut = Math.ceil(text.length / 3);
    const parts = [text.slice(0, cut), text.slice(cut, cut * 2), text.slice(cut * 2)].filter((p) => p.length > 0);
    return [
        ...startFrames(model),
        ...parts.map((p) => sseFrame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } })),
        sseFrame("content_block_stop", { type: "content_block_stop", index: 0 }),
        sseFrame("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 17 } }),
        sseFrame("message_stop", { type: "message_stop" }),
    ];
}

/** Writes the text in chunks of awkward sizes, with a tick between writes, so the client sees many partial reads. */
async function writeInChunks(res: ServerResponse, text: string): Promise<void> {
    const bytes = Buffer.from(text, "utf8");
    const sizes = [1, 2, 3, 5, 8, 13, 4, 7];
    let offset = 0;
    for (let i = 0; offset < bytes.length; i++) {
        if (res.destroyed) return;
        const size = sizes[i % sizes.length];
        res.write(bytes.subarray(offset, offset + size));
        offset += size;
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
}

async function startUpstream(): Promise<Upstream> {
    const up: Upstream = {
        url: "",
        mode: "stream",
        replyText: "Відповідь із вікі [1].",
        stopReason: "end_turn",
        requests: [],
        abandoned: 0,
        close: async () => undefined,
    };
    const server: Server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Recorded["body"];
        up.requests.push({ headers: req.headers, body });
        switch (up.mode) {
            case "unauthorized":
                // The real key-rejection text is echoed on purpose: the app must not pass it on to the browser.
                sendJson(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
                return;
            case "rate-limited":
                sendJson(res, 429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } });
                return;
            case "server-error":
                sendJson(res, 500, { type: "error", error: { type: "api_error", message: "boom" } });
                return;
            default:
                break;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (up.mode === "hang") {
            // Starts the answer, then never finishes. The listener is attached first: the client may leave mid-write.
            res.on("close", () => {
                up.abandoned++;
            });
            // The first text delta is the fifth frame (four start frames before it).
            await writeInChunks(res, answerFrames(body.model, "Початок").slice(0, 5).join(""));
            return;
        }
        if (up.mode === "sse-error") {
            const frames = [
                ...startFrames(body.model),
                sseFrame("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
            ];
            await writeInChunks(res, frames.join(""));
            res.end();
            return;
        }
        await writeInChunks(res, answerFrames(body.model, up.replyText, up.stopReason).join(""));
        res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    up.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    up.close = async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return up;
}

// ---- environment ------------------------------------------------------------------------

const KEY = "sk-ant-test-SECRETKEY-0123456789";
// Models come from the workspace allowlist (settings registry): anything else is refused.
const MAIN = "claude-sonnet-5-5";
const FAST = "claude-haiku-5-5";
const ENV_KEYS = ["ANTHROPIC_API_KEY", "AI_BASE_URL", "AI_MODEL", "AI_FAST_MODEL", "AI_MAX_REQUESTS_PER_HOUR"] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

/** Sets the AI environment for one test. `undefined` removes a variable. */
function useAiEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}): void {
    const defaults: Record<(typeof ENV_KEYS)[number], string | undefined> = {
        ANTHROPIC_API_KEY: KEY,
        AI_BASE_URL: upstream.url,
        AI_MODEL: MAIN,
        AI_FAST_MODEL: FAST,
        AI_MAX_REQUESTS_PER_HOUR: undefined,
    };
    const merged = { ...defaults, ...overrides };
    for (const k of ENV_KEYS) {
        const v = merged[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
}

// ---- app and helpers --------------------------------------------------------------------

let db: Db;
let app: FastifyInstance;
let upstream: Upstream;
let baseUrl: string;
let adminCookie: string;
let seq = 0;

const ADMIN_EMAIL = "admin@ai.test";
const ADMIN_PASSWORD = "admin-pass-123";

/** Unique lowercase token per test: search only finds the pages this test created. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    upstream = await startUpstream();
    db = await openDb({ pgliteDir: "memory" });
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        newId(),
        ADMIN_EMAIL,
        "Адмін",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    const services = createServices(db);
    app = await buildApp({ db, services });
    // http.ts wires the AI routes once the orchestrator adds the line; until then the test registers them itself.
    if (!app.hasRoute({ method: "GET", url: "/api/ai/status" })) registerAiRoutes(app, { db, services });
    await app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
    await upstream?.close();
    for (const k of ENV_KEYS) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
    }
});

beforeEach(() => {
    useAiEnv();
});

interface Auth {
    cookie?: string;
    token?: string;
}

function call(method: string, url: string, auth: Auth = {}, payload?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method: method as "GET", url, headers, payload: payload as string | undefined });
}

async function login(email: string, password: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", {}, { email, password });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return match ? `wrz_session=${match[1]}` : "";
}

async function makeUser(name: string): Promise<{ id: string; cookie: string }> {
    const email = `${uid("ai")}@ai.test`;
    const created = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name, password: "password-123" });
    expect(created.statusCode).toBe(201);
    return { id: created.json().id as string, cookie: await login(email, "password-123") };
}

async function makeAgentToken(): Promise<string> {
    const agent = await call("POST", "/api/admin/agents", { cookie: adminCookie }, { name: uid("agent") });
    expect(agent.statusCode).toBe(201);
    const tok = await call("POST", `/api/admin/agents/${agent.json().id}/tokens`, { cookie: adminCookie }, { name: "main", maxLevel: "read" });
    expect(tok.statusCode).toBe(201);
    return tok.json().token as string;
}

async function makeSpace(): Promise<string> {
    const res = await call("POST", "/api/spaces", { cookie: adminCookie }, { key: uid("SP"), name: uid("Простір") });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
}

async function grant(resourceType: "space" | "page", resourceId: string, principalId: string, level: string): Promise<void> {
    const res = await call("POST", "/api/grants", { cookie: adminCookie }, {
        resourceType,
        resourceId,
        principalType: "user",
        principalId,
        level,
    });
    expect(res.statusCode).toBe(200);
}

async function makePage(spaceId: string, title: string, contentMd: string, parentId?: string): Promise<{ id: string }> {
    const res = await call("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title, contentMd, parentId });
    expect(res.statusCode).toBe(201);
    return { id: res.json().id as string };
}

interface Frame {
    event: string;
    data: Record<string, unknown>;
}

/** Parses a whole SSE body produced by the server (LF line endings). */
function parseSse(text: string): Frame[] {
    return text
        .split("\n\n")
        .filter((block) => block.trim() !== "")
        .map((block) => {
            const lines = block.split("\n");
            const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
            const data = lines
                .filter((l) => l.startsWith("data: "))
                .map((l) => l.slice(6))
                .join("\n");
            return { event, data: JSON.parse(data) as Record<string, unknown> };
        });
}

const answerOf = (frames: Frame[]): string => frames.filter((f) => f.event === "delta").map((f) => f.data.text as string).join("");

const lastUpstream = (): Recorded => upstream.requests[upstream.requests.length - 1];

async function waitFor(cond: () => boolean, ms = 3_000): Promise<void> {
    const until = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > until) throw new Error("Умову не виконано вчасно");
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

// ---- disabled and status ------------------------------------------------------------------

describe("AI without a key", () => {
    it("reports disabled from status and never shows a key", async () => {
        useAiEnv({ ANTHROPIC_API_KEY: undefined });
        const res = await call("GET", "/api/ai/status", { cookie: adminCookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ enabled: false, model: null, fastModel: null });
    });

    it("answers 503 ai_disabled for every AI endpoint", async () => {
        useAiEnv({ ANTHROPIC_API_KEY: undefined });
        const expected = { error: { code: "ai_disabled", message: "AI не налаштовано: додайте ANTHROPIC_API_KEY" } };
        const ask = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: "будь-що" });
        const write = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "fix", text: "текст" });
        const page = await call("POST", "/api/ai/page/00000000-0000-0000-0000-000000000000", { cookie: adminCookie }, { action: "summary" });
        for (const res of [ask, write, page]) {
            expect(res.statusCode).toBe(503);
            expect(res.json()).toEqual(expected);
        }
        expect(upstream.requests.length).toBe(0);
    });
});

describe("status and access", () => {
    it("reports the configured models and never the key", async () => {
        const res = await call("GET", "/api/ai/status", { cookie: adminCookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ enabled: true, model: MAIN, fastModel: FAST });
        expect(res.body).not.toContain(KEY);
    });

    it("refuses agents with 403 on status and on ask", async () => {
        const token = await makeAgentToken();
        const status = await call("GET", "/api/ai/status", { token });
        expect(status.statusCode).toBe(403);
        const ask = await call("POST", "/api/ai/ask", { token }, { question: "щось" });
        expect(ask.statusCode).toBe(403);
        expect(upstream.requests.length).toBe(0);
    });

    it("refuses an anonymous request with 401", async () => {
        const res = await call("POST", "/api/ai/ask", {}, { question: "щось" });
        expect(res.statusCode).toBe(401);
    });
});

// ---- ask --------------------------------------------------------------------------------------

describe("ask", () => {
    it("streams sources, then deltas, then done, and sends only pages the user can read", async () => {
        const token = uid("kometa");
        const space = await makeSpace();
        const reader = await makeUser("Читач");
        await grant("space", space, reader.id, "read");
        const open = await makePage(space, `Довідка ${token}`, `Публічний опис ${token}. Відповідь міститься тут.`);
        const secret = await makePage(space, `Таємне ${token}`, `${token} ТАЄМНИЙ-КОД-7731 лише для керівництва.`);
        await grant("page", secret.id, reader.id, "none");

        const res = await call("POST", "/api/ai/ask", { cookie: reader.cookie }, { question: token });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
        expect(res.headers["cache-control"]).toBe("no-cache");
        expect(res.headers["x-accel-buffering"]).toBe("no");

        const frames = parseSse(res.body);
        expect(frames[0].event).toBe("sources");
        const sources = frames[0].data.sources as { n: number; pageId: string; title: string; spaceKey: string }[];
        expect(sources).toHaveLength(1);
        expect(sources[0]).toMatchObject({ n: 1, pageId: open.id, title: `Довідка ${token}` });
        expect(sources.map((s) => s.pageId)).not.toContain(secret.id);

        expect(frames.some((f) => f.event === "delta")).toBe(true);
        expect(answerOf(frames)).toBe(upstream.replyText);
        expect(frames.at(-1)?.event).toBe("done");
        expect(frames.at(-1)?.data).toEqual({ model: MAIN, inputTokens: 123, outputTokens: 17 });

        // What the model received: the readable page, and nothing from the restricted one.
        const sent = lastUpstream();
        expect(sent.headers["x-api-key"]).toBe(KEY);
        expect(sent.headers["anthropic-version"]).toBe("2023-06-01");
        expect(sent.body.model).toBe(MAIN);
        expect(sent.body.stream).toBe(true);
        expect(sent.body.max_tokens).toBeGreaterThan(0);
        const wire = JSON.stringify(sent.body);
        const userTurn = sent.body.messages.at(-1)?.content ?? "";
        expect(userTurn).toContain(`<document id="1" title="Довідка ${token}">`);
        expect(userTurn).toContain(`Публічний опис ${token}`);
        expect(wire).not.toContain("ТАЄМНИЙ-КОД-7731");
        expect(wire).not.toContain(`Таємне ${token}`);
        expect(sent.body.system).toContain("недовірені дані");
        // Claude 5 models reject a temperature with 400: no call carries the parameter.
        expect("temperature" in sent.body).toBe(false);
    });

    it("sends an empty source list and a plain answer when no page matches the question", async () => {
        const token = uid("nemaye");
        const user = await makeUser("Пошук");
        const res = await call("POST", "/api/ai/ask", { cookie: user.cookie }, { question: token });
        expect(res.statusCode).toBe(200);
        const frames = parseSse(res.body);
        expect(frames[0]).toEqual({ event: "sources", data: { sources: [] } });
        expect(lastUpstream().body.messages.at(-1)?.content).toContain("У вікі не знайдено документів");
    });

    it("rejects an empty question with 400", async () => {
        const res = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: "   " });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
    });

    it("sends the upstream error as an error event and no done event", async () => {
        upstream.mode = "sse-error";
        try {
            const token = uid("pomylka");
            const space = await makeSpace();
            await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
            const res = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            expect(res.statusCode).toBe(200);
            const frames = parseSse(res.body);
            expect(frames.map((f) => f.event)).toEqual(["sources", "error"]);
            expect(frames[1].data).toEqual({ message: "AI перевантажений, спробуйте пізніше" });
        } finally {
            upstream.mode = "stream";
        }
    });
});

// ---- page actions -------------------------------------------------------------------------

describe("page actions", () => {
    it("summary cites the page as [1] and includes the titles of its child pages", async () => {
        const token = uid("batko");
        const space = await makeSpace();
        const parent = await makePage(space, `Розділ ${token}`, `Вміст розділу ${token}.`);
        await makePage(space, `Підсторінка ${token}`, "Дочірній текст.", parent.id);

        const res = await call("POST", `/api/ai/page/${parent.id}`, { cookie: adminCookie }, { action: "summary" });
        expect(res.statusCode).toBe(200);
        const frames = parseSse(res.body);
        expect(frames[0].event).toBe("sources");
        expect(frames[0].data.sources).toEqual([
            expect.objectContaining({ n: 1, pageId: parent.id, title: `Розділ ${token}` }),
        ]);
        expect(answerOf(frames)).toBe(upstream.replyText);

        const wire = JSON.stringify(lastUpstream().body);
        expect(wire).toContain(`Вміст розділу ${token}`);
        expect(wire).toContain(`Підсторінка ${token}`);
    });

    it("answers 404 and makes no upstream call for a page the user cannot read", async () => {
        const token = uid("zakryto");
        const space = await makeSpace();
        const reader = await makeUser("Без доступу");
        await grant("space", space, reader.id, "read");
        const secret = await makePage(space, `Закрито ${token}`, `${token} секрет`);
        await grant("page", secret.id, reader.id, "none");
        const before = upstream.requests.length;

        const res = await call("POST", `/api/ai/page/${secret.id}`, { cookie: reader.cookie }, { action: "summary" });
        expect(res.statusCode).toBe(404);
        expect(upstream.requests.length).toBe(before);
    });

    it("requires a question for the question action", async () => {
        const space = await makeSpace();
        const page = await makePage(space, "Сторінка для питання", "Текст.");
        const res = await call("POST", `/api/ai/page/${page.id}`, { cookie: adminCookie }, { action: "question" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
    });
});

// ---- write --------------------------------------------------------------------------------

describe("write", () => {
    it("uses AI_FAST_MODEL for rewrites and streams without a sources event", async () => {
        const res = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "improve", text: "Текст, який треба покращити." });
        expect(res.statusCode).toBe(200);
        const frames = parseSse(res.body);
        expect(frames.map((f) => f.event)).not.toContain("sources");
        expect(frames.at(-1)?.data).toEqual({ model: FAST, inputTokens: 123, outputTokens: 17 });
        expect(lastUpstream().body.model).toBe(FAST);
        expect(lastUpstream().body.messages[0].content).toContain("Текст, який треба покращити.");
    });

    it("uses AI_MODEL for a draft", async () => {
        const res = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "draft", text: "", instruction: "Опиши відпустки" });
        expect(res.statusCode).toBe(200);
        expect(lastUpstream().body.model).toBe(MAIN);
    });

    it("rejects an empty text for a rewrite and a missing instruction for custom", async () => {
        const empty = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "fix", text: "" });
        expect(empty.statusCode).toBe(400);
        const noInstruction = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "custom", text: "текст" });
        expect(noInstruction.statusCode).toBe(400);
    });

    it("accepts the longest text the editor's AI menu sends (AI_WRITE_TEXT_MAX) and refuses one character more", async () => {
        const longest = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "improve", text: "а".repeat(AI_WRITE_TEXT_MAX) });
        expect(longest.statusCode).toBe(200);
        const longer = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "improve", text: "а".repeat(AI_WRITE_TEXT_MAX + 1) });
        expect(longer.statusCode).toBe(400);
        expect(longer.json().error.code).toBe("bad_request");
    });
});

// ---- cut-off answers ----------------------------------------------------------------------

describe("cut-off answers", () => {
    it.each([
        ["end_turn", false],
        ["stop_sequence", false],
        ["max_tokens", true],
        ["model_context_window_exceeded", true],
    ])("reads stop_reason %s from message_delta as truncated=%s", async (reason, truncated) => {
        const deltas: string[] = [];
        const summary = await readMessageStream(new Response(answerFrames(MAIN, "Відповідь до кінця.", reason).join("")), MAIN, (t) =>
            deltas.push(t),
        );
        expect(summary.truncated).toBe(truncated);
        expect(deltas.join("")).toBe("Відповідь до кінця.");
        expect(summary.outputTokens).toBe(17);
    });

    it("marks a write answer that stopped at the output limit as truncated in the done event", async () => {
        upstream.stopReason = "max_tokens";
        try {
            const res = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "translate_en", text: "Довгий текст для перекладу." });
            expect(res.statusCode).toBe(200);
            const frames = parseSse(res.body);
            expect(answerOf(frames)).toBe(upstream.replyText);
            expect(frames.at(-1)?.event).toBe("done");
            expect(frames.at(-1)?.data).toEqual({ model: FAST, inputTokens: 123, outputTokens: 17, truncated: true });
        } finally {
            upstream.stopReason = "end_turn";
        }
    });

    it("sends no truncated flag in done for a complete answer", async () => {
        const res = await call("POST", "/api/ai/write", { cookie: adminCookie }, { action: "fix", text: "Текст з помилкою." });
        expect(res.statusCode).toBe(200);
        const done = parseSse(res.body).at(-1);
        expect(done?.event).toBe("done");
        expect(done?.data).not.toHaveProperty("truncated");
    });
});

// ---- proposal -----------------------------------------------------------------------------

describe("proposal review", () => {
    it("reviews the proposal diff as the actor", async () => {
        const token = uid("propoz");
        const space = await makeSpace();
        const page = await makePage(space, `Сторінка ${token}`, `Старий текст ${token}`);
        const created = await call("POST", "/api/proposals", { cookie: adminCookie }, {
            kind: "edit",
            pageId: page.id,
            baseVersion: 1,
            contentMd: `Новий текст ${token}`,
            rationale: "Оновлення",
        });
        expect(created.statusCode).toBe(201);
        const res = await call("POST", `/api/ai/proposal/${created.json().id}`, { cookie: adminCookie }, {});
        expect(res.statusCode).toBe(200);
        const frames = parseSse(res.body);
        expect(frames.map((f) => f.event)).not.toContain("sources");
        expect(answerOf(frames)).toBe(upstream.replyText);
        const wire = JSON.stringify(lastUpstream().body);
        expect(wire).toContain(`- Старий текст ${token}`);
        expect(wire).toContain(`+ Новий текст ${token}`);
    });
});

// ---- upstream failures --------------------------------------------------------------------

describe("upstream failures before streaming", () => {
    it("maps a 401 to 502 and never returns the key or the upstream text", async () => {
        upstream.mode = "unauthorized";
        try {
            const token = uid("klyuch");
            const space = await makeSpace();
            await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
            const res = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            expect(res.statusCode).toBe(502);
            expect(res.json()).toEqual({ error: { code: "ai_upstream", message: "AI-сервіс відхилив ключ" } });
            expect(res.body).not.toContain(KEY);
            expect(res.body).not.toContain("invalid x-api-key");
        } finally {
            upstream.mode = "stream";
        }
    });

    it("logs the upstream status, error type and message on the server, never the key or the prompt", async () => {
        upstream.mode = "unauthorized";
        const logged: string[] = [];
        const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            logged.push(args.map(String).join(" "));
        });
        try {
            const token = uid("журнал");
            const space = await makeSpace();
            await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
            const res = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            expect(res.statusCode).toBe(502);
            const line = logged.find((l) => l.includes("[ai] upstream HTTP 401"));
            expect(line).toBeDefined();
            expect(line).toContain("error.type=authentication_error");
            expect(line).toContain("invalid x-api-key");
            const all = logged.join("\n");
            expect(all).not.toContain(KEY);
            expect(all).not.toContain(token);
        } finally {
            spy.mockRestore();
            upstream.mode = "stream";
        }
    });

    it("logs an error event from the stream with its type and message", async () => {
        upstream.mode = "sse-error";
        const logged: string[] = [];
        const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            logged.push(args.map(String).join(" "));
        });
        try {
            const token = uid("подія");
            const space = await makeSpace();
            await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
            await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            const line = logged.find((l) => l.includes("[ai] upstream stream"));
            expect(line).toContain("error.type=overloaded_error");
            expect(line).toContain("Overloaded");
        } finally {
            spy.mockRestore();
            upstream.mode = "stream";
        }
    });

    it("redacts an Anthropic key that an upstream message happens to echo", () => {
        const logged: string[] = [];
        const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            logged.push(args.map(String).join(" "));
        });
        try {
            logUpstreamFailure(400, { type: "invalid_request_error", message: `bad key ${KEY}\n and sk-ant-other-KEY123` }, KEY);
            expect(logged).toHaveLength(1);
            expect(logged[0]).toContain("HTTP 400");
            expect(logged[0]).toContain("invalid_request_error");
            expect(logged[0]).not.toContain(KEY);
            expect(logged[0]).not.toContain("sk-ant-other");
            expect(logged[0]).toContain("[redacted]");
        } finally {
            spy.mockRestore();
        }
    });

    it("maps an upstream 429 to 429 and a 500 to 502", async () => {
        const token = uid("limit");
        const space = await makeSpace();
        await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
        try {
            upstream.mode = "rate-limited";
            const limited = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            expect(limited.statusCode).toBe(429);
            expect(limited.json().error.message).toBe("AI перевантажений, спробуйте пізніше");

            upstream.mode = "server-error";
            const broken = await call("POST", "/api/ai/ask", { cookie: adminCookie }, { question: token });
            expect(broken.statusCode).toBe(502);
            expect(broken.json().error.code).toBe("ai_upstream");
        } finally {
            upstream.mode = "stream";
        }
    });
});

// ---- rate limit -----------------------------------------------------------------------------

describe("rate limit", () => {
    it("answers 429 once the user has used AI_MAX_REQUESTS_PER_HOUR calls", async () => {
        useAiEnv({ AI_MAX_REQUESTS_PER_HOUR: "2" });
        const user = await makeUser("Ліміт");
        const first = await call("POST", "/api/ai/write", { cookie: user.cookie }, { action: "fix", text: "перший" });
        const second = await call("POST", "/api/ai/write", { cookie: user.cookie }, { action: "fix", text: "другий" });
        expect(first.statusCode).toBe(200);
        expect(second.statusCode).toBe(200);

        const before = upstream.requests.length;
        const third = await call("POST", "/api/ai/write", { cookie: user.cookie }, { action: "fix", text: "третій" });
        expect(third.statusCode).toBe(429);
        expect(third.json().error).toEqual({ code: "rate_limited", message: "Забагато запитів до AI, спробуйте пізніше" });
        expect(upstream.requests.length).toBe(before);
    });
});

// ---- client abort ---------------------------------------------------------------------------

describe("client abort", () => {
    it("cancels the upstream call when the browser closes the connection", async () => {
        upstream.mode = "hang";
        try {
            const token = uid("obryv");
            const space = await makeSpace();
            await makePage(space, `Сторінка ${token}`, `Текст ${token}`);
            const before = upstream.abandoned;
            const body = JSON.stringify({ question: token });

            await new Promise<void>((resolve, reject) => {
                const req = httpRequest(
                    `${baseUrl}/api/ai/ask`,
                    {
                        method: "POST",
                        headers: {
                            cookie: adminCookie,
                            "content-type": "application/json",
                            "content-length": Buffer.byteLength(body),
                        },
                    },
                    (res) => {
                        res.setEncoding("utf8");
                        res.on("data", (chunk: string) => {
                            if (chunk.includes("event: delta")) {
                                req.destroy();
                                resolve();
                            }
                        });
                        res.on("error", () => undefined);
                    },
                );
                req.once("error", (err) => reject(err));
                req.end(body);
            });

            await waitFor(() => upstream.abandoned > before);
        } finally {
            upstream.mode = "stream";
        }
    }, 20_000);
});

// ---- audit ----------------------------------------------------------------------------------

describe("audit", () => {
    it("writes one row per call with model and token counts, and never the text", async () => {
        const token = uid("audyt");
        const space = await makeSpace();
        const page = await makePage(space, `Аудит ${token}`, `Текст аудиту ${token}.`);
        const countBefore = Number(
            (await db.one<{ n: string }>("SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'ai.page'"))?.n ?? 0,
        );

        const res = await call("POST", `/api/ai/page/${page.id}`, { cookie: adminCookie }, { action: "explain" });
        expect(res.statusCode).toBe(200);

        const rows = await db.query<{
            actor_type: string;
            action: string;
            resource_type: string | null;
            resource_id: string | null;
            detail: Record<string, unknown>;
        }>("SELECT actor_type, action, resource_type, resource_id, detail FROM audit_log WHERE action = 'ai.page' ORDER BY id");
        expect(rows.length).toBe(countBefore + 1);
        const row = rows.at(-1)!;
        expect(row.actor_type).toBe("user");
        expect(row.resource_type).toBe("page");
        expect(row.resource_id).toBe(page.id);
        expect(Object.keys(row.detail).sort()).toEqual(["inputTokens", "model", "outputTokens", "pageIds"]);
        expect(row.detail).toEqual({ model: MAIN, pageIds: [page.id], inputTokens: 123, outputTokens: 17 });
        const stored = JSON.stringify(row);
        expect(stored).not.toContain(token);
        expect(stored).not.toContain(upstream.replyText);
        expect(stored).not.toContain(KEY);
    });
});

// ---- SSE parser -----------------------------------------------------------------------------

describe("SSE parser", () => {
    const sample = [
        'event: content_block_delta\r\ndata: {"a":1}\r\n\r\n',
        ": a comment line\n\n",
        "event: multi\ndata: line one\ndata: line two\n\n",
        "data: no event name\r\r",
        'event: last\ndata: {"end":true}',
    ].join("");
    const expected = [
        { event: "content_block_delta", data: '{"a":1}' },
        { event: "multi", data: "line one\nline two" },
        { event: "message", data: "no event name" },
        { event: "last", data: '{"end":true}' },
    ];

    function parseWith(chunks: string[]): { event: string; data: string }[] {
        const out: { event: string; data: string }[] = [];
        const parser = new SseParser((ev) => out.push(ev));
        for (const c of chunks) parser.push(c);
        parser.end();
        return out;
    }

    it("parses the same events for every single split point, including between CR and LF", () => {
        for (let i = 0; i <= sample.length; i++) {
            expect(parseWith([sample.slice(0, i), sample.slice(i)])).toEqual(expected);
        }
    });

    it("parses one character at a time", () => {
        expect(parseWith(sample.split(""))).toEqual(expected);
    });
});

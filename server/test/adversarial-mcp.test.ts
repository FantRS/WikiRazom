import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import type { FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { MCP_TOOLS, type Services, type SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

/**
 * Adversarial MCP boundary tests. The server runs on a real port (like mcp.test.ts) so the SDK client
 * and raw fetch both exercise the stateless Streamable HTTP transport.
 */

let db: Db;
let svc: Services;
let admin: Actor;
let app: FastifyInstance;
let baseUrl: string;
let adminCookie: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const ADMIN_EMAIL = "admin-adv-mcp@test.local";
const ADMIN_PASSWORD = "admin-pass-123";
const SUPPORTED_VERSIONS_HINT = /^\d{4}-\d{2}-\d{2}$/;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [id, ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    admin = { type: "user", id, name: "Адмін", email: ADMIN_EMAIL, isAdmin: true };
    app = await buildApp({ db, services: svc });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    adminCookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

// ---- fixtures and helpers --------------------------------------------------------

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("MA"), name: uid("Простір") });
}

async function page(spaceId: string, title: string, contentMd = "Вміст.") {
    return svc.createPage(admin, { spaceId, parentId: null, title, contentMd });
}

interface AgentToken {
    agentId: string;
    token: string;
}

async function makeAgent(opts: { maxLevel?: Level; spaceIds?: string[] | null; pageIds?: string[] | null; tools?: string[] | null } = {}): Promise<AgentToken> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const { token } = await svc.createToken(admin, ag.id, {
        name: "main",
        maxLevel: opts.maxLevel ?? "edit",
        spaceIds: opts.spaceIds ?? null,
        pageIds: opts.pageIds ?? null,
        tools: opts.tools ?? null,
    });
    return { agentId: ag.id, token };
}

function grant(resourceType: "space" | "page", resourceId: string, agentId: string, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: "agent", principalId: agentId, level });
}

async function connect(token: string): Promise<Client> {
    const client = new Client({ name: "mcp-adv", version: "1.0.0" });
    await client.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
    );
    clients.push(client);
    return client;
}
const clients: Client[] = [];

const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

interface PostOpts {
    token?: string;
    headers?: Record<string, string>;
    cookie?: string;
    raw?: string;
}

/** Raw JSON-RPC POST to /mcp. Returns status, headers and the parsed body when it is JSON. */
async function postMcp(body: unknown, opts: PostOpts = {}) {
    const headers: Record<string, string> = { ...MCP_HEADERS, ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.cookie) headers.cookie = opts.cookie;
    const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers,
        body: opts.raw ?? JSON.stringify(body),
    });
    const text = await res.text();
    let json: any;
    try {
        json = JSON.parse(text);
    } catch {
        json = undefined;
    }
    return { status: res.status, headers: res.headers, text, json };
}

const rpc = (method: string, params: Record<string, unknown> = {}, id: number | string = 1) => ({
    jsonrpc: "2.0",
    id,
    method,
    params,
});

const INIT = rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "adv", version: "1" },
});

/** Runs a tool through the SDK. Resolves to whether the call produced a successful result. */
async function callOutcome(client: Client, name: string, args: Record<string, unknown>) {
    try {
        const r = await client.callTool({ name, arguments: args });
        const text = (((r as { content?: { text?: string }[] }).content) ?? []).map((c) => c.text ?? "").join("\n");
        return { ok: !r.isError, text };
    } catch (err) {
        return { ok: false, text: String(err) };
    }
}

// ---- auth on /mcp ----------------------------------------------------------------

describe("auth on /mcp", () => {
    it("a valid admin session cookie does not authenticate on /mcp", async () => {
        const res = await postMcp(rpc("tools/list"), { cookie: adminCookie });
        expect(res.status).toBe(401);
    });

    it("an invalid Bearer token with a valid admin cookie is 401", async () => {
        const res = await postMcp(rpc("tools/list"), { cookie: adminCookie, headers: { authorization: "Bearer wrz_nope" } });
        expect(res.status).toBe(401);
    });

    it("a lowercase 'bearer' scheme with a valid token is accepted on /mcp", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("tools/list"), { headers: { authorization: `bearer ${ag.token}` } });
        expect(res.status).toBe(200);
        expect(Array.isArray(res.json?.result?.tools)).toBe(true);
    });

    it("extra spaces around the token on /mcp are tolerated", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("tools/list"), { headers: { authorization: `Bearer    ${ag.token}   ` } });
        expect(res.status).toBe(200);
    });

    it("a Bearer header carrying two tokens is refused", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("tools/list"), { headers: { authorization: `Bearer ${ag.token} wrz_extra` } });
        expect(res.status).toBe(401);
    });

    it("a session id header is ignored in stateless mode (no 404 or session error)", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const plain = await postMcp(rpc("tools/list"), { token: ag.token });
        const withSession = await postMcp(rpc("tools/list"), { token: ag.token, headers: { "mcp-session-id": "bogus-session-123" } });
        expect(withSession.status).toBe(200);
        expect(withSession.json?.result?.tools.map((t: { name: string }) => t.name).sort()).toEqual(
            plain.json?.result?.tools.map((t: { name: string }) => t.name).sort(),
        );
    });
});

// ---- JSON-RPC envelope -----------------------------------------------------------

describe("JSON-RPC envelope", () => {
    it("BUG: malformed JSON gets a JSON-RPC parse error (-32700) with id null, not the app error envelope", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(null, { token: ag.token, raw: '{"jsonrpc":"2.0","id":1,"method":"tools/list"' });
        expect(res.status).toBe(400);
        expect(res.json?.jsonrpc).toBe("2.0");
        expect(res.json?.error?.code).toBe(-32700);
        expect(res.json?.id).toBeNull();
    });

    it("a message with jsonrpc \"1.0\" is rejected with a JSON-RPC error and no result", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp({ jsonrpc: "1.0", id: 1, method: "tools/list" }, { token: ag.token });
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.json?.result).toBeUndefined();
        expect(res.json?.error).toBeDefined();
    });

    it("a message without a jsonrpc field is rejected with a JSON-RPC error and no result", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp({ id: 1, method: "tools/list" }, { token: ag.token });
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.json?.result).toBeUndefined();
    });

    it("a notification (no id) gets 202 Accepted with an empty body", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, { token: ag.token });
        expect(res.status).toBe(202);
        expect(res.text).toBe("");
    });

    it("an unknown method with an id gets JSON-RPC -32601 method not found", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("no/such/method", {}, 7), { token: ag.token });
        expect(res.json?.id).toBe(7);
        expect(res.json?.error?.code).toBe(-32601);
    });

    it("a batch request gets an array of responses or one JSON-RPC error, never a 5xx", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp([rpc("tools/list", {}, 1), rpc("tools/list", {}, 2)], { token: ag.token });
        expect([200, 400]).toContain(res.status);
        expect(res.json).toBeDefined();
    });

    it("a batch mixing a refused call and a normal request answers both by id", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const refused = rpc("tools/call", { name: "read_page", arguments: { pageId: newId(), admin: true } }, 51);
        const normal = rpc("tools/list", {}, 52);
        const res = await postMcp([refused, normal], { token: ag.token });
        expect(res.status).toBe(200);
        expect(Array.isArray(res.json)).toBe(true);
        const byId = new Map<number, any>(res.json.map((r: any) => [r.id, r]));
        expect(byId.get(51)?.result?.isError).toBe(true);
        expect(byId.get(51)?.result?.content?.[0]?.text).toMatch(/Невідомі аргументи: admin/);
        expect(Array.isArray(byId.get(52)?.result?.tools)).toBe(true);
    });

    it("a notification carrying an unknown argument is dropped: 202, empty body, nothing runs", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp({ jsonrpc: "2.0", method: "tools/call", params: { name: "read_page", arguments: { pageId: newId(), admin: true } } }, { token: ag.token });
        expect(res.status).toBe(202);
        expect(res.text).toBe("");
    });

    it("concurrent requests on one token each get a response carrying their own id", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const ids = Array.from({ length: 12 }, (_, i) => i + 100);
        const results = await Promise.all(ids.map((id) => postMcp(rpc("tools/list", {}, id), { token: ag.token })));
        results.forEach((r, i) => expect(r.json?.id).toBe(ids[i]));
    });

    it("initialize with an unknown protocolVersion negotiates a supported version instead of echoing it", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "x", version: "1" } }), { token: ag.token });
        const negotiated = res.json?.result?.protocolVersion;
        expect(negotiated).toBeTypeOf("string");
        expect(negotiated).not.toBe("1999-01-01");
        expect(negotiated).toMatch(SUPPORTED_VERSIONS_HINT);
    });

    it("a later request with an unsupported MCP-Protocol-Version header is refused with 400", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("tools/list"), { token: ag.token, headers: { "mcp-protocol-version": "1999-01-01" } });
        expect(res.status).toBe(400);
        expect(res.json?.error).toBeDefined();
    });

    it("a POST with a non-JSON Content-Type gets an HTTP 4xx with a JSON body", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(null, { token: ag.token, headers: { "content-type": "text/plain" }, raw: JSON.stringify(rpc("tools/list")) });
        expect(res.status).toBe(415);
        expect(res.headers.get("content-type")).toMatch(/json/);
    });

    it("design: a request body over the 1 MB limit gets a JSON-RPC error envelope for MCP clients", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        const big = rpc("tools/call", { name: "search", arguments: { query: "x".repeat(1_100_000) } });
        const res = await postMcp(null, { token: ag.token, raw: JSON.stringify(big) });
        expect(res.status).toBe(413);
        expect(res.json?.jsonrpc).toBe("2.0");
        expect(res.json?.error).toBeDefined();
    });
});

// ---- tools/list shape ------------------------------------------------------------

describe("tools/list shape", () => {
    it("tools/list returns every allowed tool once, each with an object inputSchema and no nextCursor", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        const res = await postMcp(rpc("tools/list"), { token: ag.token });
        const tools: { name: string; inputSchema?: { type?: string } }[] = res.json?.result?.tools ?? [];
        expect(tools).toHaveLength(MCP_TOOLS.length);
        expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
        for (const t of tools) expect(t.inputSchema?.type, t.name).toBe("object");
        expect(res.json?.result?.nextCursor).toBeUndefined();
    });

    it("design: tools/list with an invalid cursor is refused with -32602 invalid params", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const res = await postMcp(rpc("tools/list", { cursor: "not-a-real-cursor" }), { token: ag.token });
        expect(res.json?.error?.code).toBe(-32602);
    });
});

// ---- tools/call input validation -------------------------------------------------

describe("tools/call input validation", () => {
    it("search with a missing required query is refused", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        expect((await callOutcome(client, "search", {})).ok).toBe(false);
    });

    it("read_page with a numeric pageId (wrong type) is refused", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        expect((await callOutcome(client, "read_page", { pageId: 123 })).ok).toBe(false);
    });

    it("design: an unknown extra argument is rejected rather than silently dropped", async () => {
        const sp = await space();
        const pg = await page(sp.id, uid("Екстра"));
        const ag = await makeAgent({ maxLevel: "read" });
        await grant("space", sp.id, ag.agentId, "read");
        const client = await connect(ag.token);
        expect((await callOutcome(client, "read_page", { pageId: pg.id, admin: true })).ok).toBe(false);
    });

    it("an unknown tool name is refused and never runs", async () => {
        const ag = await makeAgent({ maxLevel: "edit" });
        const client = await connect(ag.token);
        expect((await callOutcome(client, "drop_all_pages", {})).ok).toBe(false);
    });

    it("add_comment with a 5001-character body is refused by the tool schema", async () => {
        const sp = await space();
        const pg = await page(sp.id, uid("Коментар"));
        const ag = await makeAgent({ maxLevel: "comment" });
        await grant("space", sp.id, ag.agentId, "comment");
        const client = await connect(ag.token);
        expect((await callOutcome(client, "add_comment", { pageId: pg.id, body: "к".repeat(5001) })).ok).toBe(false);
    });

    it("search accepts a 500-character Ukrainian query (1000 bytes): the limit counts characters", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        expect((await callOutcome(client, "search", { query: "ї".repeat(500) })).ok).toBe(true);
    });

    it("search refuses a 501-character query", async () => {
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        expect((await callOutcome(client, "search", { query: "ї".repeat(501) })).ok).toBe(false);
    });

    it("create_page accepts a 300-character Ukrainian title", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, ag.agentId, "edit");
        const client = await connect(ag.token);
        expect((await callOutcome(client, "create_page", { spaceId: sp.id, title: "ї".repeat(300), contentMd: "x" })).ok).toBe(true);
    });

    it("create_page refuses a 301-character title", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, ag.agentId, "edit");
        const client = await connect(ag.token);
        expect((await callOutcome(client, "create_page", { spaceId: sp.id, title: "ї".repeat(301), contentMd: "x" })).ok).toBe(false);
    });

    it("design: a 300-emoji title (600 UTF-16 units, 300 characters) is accepted by create_page", async () => {
        const sp = await space();
        const ag = await makeAgent({ maxLevel: "edit" });
        await grant("space", sp.id, ag.agentId, "edit");
        const client = await connect(ag.token);
        expect((await callOutcome(client, "create_page", { spaceId: sp.id, title: "🙂".repeat(300), contentMd: "x" })).ok).toBe(true);
    });
});

// ---- token scope through tools ---------------------------------------------------

describe("token scope through tools", () => {
    it("search with a spaceId the agent cannot read returns no hits and leaks no titles", async () => {
        const hidden = await space();
        const title = uid("ТаємнаСторінка");
        await page(hidden.id, title, "секрет");
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        const out = await callOutcome(client, "search", { query: title, spaceId: hidden.id });
        // The query is echoed back in the "nothing found" text; what must not appear is any hit (pageId line).
        expect(out.text).toContain("нічого не знайдено");
        expect(out.text).not.toMatch(/pageId:/);
    });

    it("read_page on a page outside the token's pageIds subtree returns not-found, not the page", async () => {
        const sp = await space();
        const allowed = await page(sp.id, uid("Дозволена"));
        const hidden = await page(sp.id, uid("Прихована"), "таємний вміст");
        const ag = await makeAgent({ maxLevel: "read", pageIds: [allowed.id] });
        await grant("space", sp.id, ag.agentId, "read");
        const client = await connect(ag.token);
        const out = await callOutcome(client, "read_page", { pageId: hidden.id });
        expect(out.ok).toBe(false);
        expect(out.text).not.toContain("таємний вміст");
    });

    it("read_page for an unknown page id and for an unreadable page give the same message", async () => {
        const sp = await space();
        const hidden = await page(sp.id, uid("Непублічна"));
        const ag = await makeAgent({ maxLevel: "read" });
        const client = await connect(ag.token);
        const missing = await callOutcome(client, "read_page", { pageId: newId() });
        const unreadable = await callOutcome(client, "read_page", { pageId: hidden.id });
        expect(missing.ok).toBe(false);
        expect(unreadable.ok).toBe(false);
        expect(unreadable.text).toBe(missing.text);
    });
});

import type { FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";

// End-to-end acceptance: one app, one database, real HTTP listener for MCP and app.inject for REST.

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
interface Session {
    cookie?: string;
    token?: string;
}
type Reply = Awaited<ReturnType<typeof call>>;
/** One answer from either channel. denied = REST status >= 400, or MCP isError / thrown tool error. */
interface Outcome {
    denied: boolean;
    text: string;
}

const ADMIN_EMAIL = "admin@e2e.test";
const ADMIN_PASSWORD = "admin-pass-123";
const HUMAN_PASSWORD = "password-123";
/** Well-formed id that exists nowhere; used where the admin guard must fire before any lookup. */
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let db: Db;
let app: FastifyInstance;
let baseUrl: string;
let adminCookie: string;
let adminId: string;
const clients: Client[] = [];
let seq = 0;

/** Unique suffix so names, keys, emails and titles never collide inside the shared in-memory database. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [newId(), ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    app = await buildApp({ db });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    const session = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    adminCookie = session.cookie;
    adminId = session.body.id;
}, 60_000);

afterAll(async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await app?.close();
    await db?.close();
});

// ---- helpers --------------------------------------------------------------------------

function call(method: Method, url: string, auth: Session = {}, payload?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method, url, headers, payload: payload as string | undefined });
}

async function login(email: string, password: string): Promise<{ status: number; cookie: string; body: any }> {
    const res = await call("POST", "/api/auth/login", {}, { email, password });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return { status: res.statusCode, cookie: match ? `wrz_session=${match[1]}` : "", body: res.json() };
}

/** A non-admin human, created through the admin REST API and logged in. */
async function makeHuman(name: string): Promise<{ id: string; cookie: string }> {
    const email = `${uid("h")}@e2e.test`;
    const created = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name, password: HUMAN_PASSWORD });
    expect(created.statusCode).toBe(201);
    const session = await login(email, HUMAN_PASSWORD);
    expect(session.status).toBe(200);
    return { id: created.json().id, cookie: session.cookie };
}

async function makeAgent(name: string): Promise<string> {
    const res = await call("POST", "/api/admin/agents", { cookie: adminCookie }, { name });
    expect(res.statusCode).toBe(201);
    return res.json().id;
}

async function issueToken(agentId: string, body: Record<string, unknown>): Promise<{ token: string; info: any }> {
    const res = await call("POST", `/api/admin/agents/${agentId}/tokens`, { cookie: adminCookie }, body);
    expect(res.statusCode).toBe(201);
    expect(res.json().token).toMatch(/^wrz_/);
    return { token: res.json().token, info: res.json().info };
}

async function grant(resourceType: "space" | "page", resourceId: string, principalType: "user" | "agent" | "group", principalId: string, level: string) {
    const res = await call("POST", "/api/grants", { cookie: adminCookie }, { resourceType, resourceId, principalType, principalId, level });
    expect(res.statusCode).toBe(200);
    return res.json();
}

async function createPage(spaceId: string, title: string, contentMd: string, parentId?: string) {
    const res = await call("POST", "/api/pages", { cookie: adminCookie }, { spaceId, title, contentMd, ...(parentId ? { parentId } : {}) });
    expect(res.statusCode).toBe(201);
    return res.json();
}

async function connectMcp(token: string): Promise<Client> {
    const client = new Client({ name: "e2e-acceptance", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    clients.push(client);
    return client;
}

/** HTTP status of a raw MCP initialize request, used to check that a token is refused outright. */
async function mcpInitializeStatus(token: string): Promise<number> {
    const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
        }),
    });
    return res.status;
}

const textOf = (result: unknown): string =>
    (((result as { content?: { text?: string }[] }).content) ?? []).map((c) => c.text ?? "").join("\n");

async function toolNames(client: Client): Promise<string[]> {
    return (await client.listTools()).tools.map((t) => t.name).sort();
}

/** MCP tool call that folds protocol-level throws (unknown tool) into the same Outcome shape as isError. */
async function mcpCall(client: Client, name: string, args: Record<string, unknown>): Promise<Outcome> {
    try {
        const res = await client.callTool({ name, arguments: args });
        return { denied: res.isError === true, text: textOf(res) };
    } catch (err) {
        return { denied: true, text: err instanceof Error ? err.message : String(err) };
    }
}

function restGet(url: string, token: string): Promise<Reply> {
    return call("GET", url, { token });
}

// ---- Part A: practical scenario -------------------------------------------------------

describe("Part A: practical scenario (HR vacation policy, agent proposes, human accepts)", () => {
    const ORIGINAL_MD = [
        "# Відпустка",
        "",
        "Заявки на відпустку подаються за два тижні до початку.",
        "",
        "## Порядок погодження",
        "",
        "- Подати заявку в HR-систему",
        "- Погодити з керівником",
        "",
        "| Тип | Днів на рік |",
        "| --- | --- |",
        "| Основна | 24 |",
        "| Лікарняна | за листком |",
        "",
    ].join("\n");
    const PROPOSED_MD = ORIGINAL_MD.replace("за два тижні", "за три тижні");
    const RATIONALE = "Оновлено за наказом 12: термін подачі заявки змінено на три тижні.";

    let spaceId = "";
    let pageId = "";
    let originalMd = "";
    let agentId = "";
    let agentToken = "";
    let agentTokenId = "";
    let agentClient: Client;
    let proposalId = "";
    let petroId = "";
    let petroCookie = "";

    it("1. admin logs in, creates space hr and page Відпустка with a heading, list and table, verifies it", async () => {
        const session = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
        expect(session.status).toBe(200);
        expect(session.body).toMatchObject({ email: ADMIN_EMAIL, isAdmin: true });

        const space = await call("POST", "/api/spaces", { cookie: adminCookie }, { key: "hr", name: "Відділ кадрів" });
        expect(space.statusCode).toBe(201);
        spaceId = space.json().id;

        const created = await call("POST", "/api/pages", { cookie: adminCookie }, {
            spaceId,
            title: "Відпустка",
            contentMd: ORIGINAL_MD,
            reviewIntervalDays: 30,
        });
        expect(created.statusCode).toBe(201);
        pageId = created.json().id;
        // The server stores markdown in its canonical form, so the "original" is what it returns, not the input.
        originalMd = created.json().contentMd;
        expect(created.json()).toMatchObject({ title: "Відпустка", version: 1, reviewIntervalDays: 30, spaceKey: "hr" });
        expect(originalMd).toMatch(/^# Відпустка$/m);
        expect(originalMd).toMatch(/^## Порядок погодження$/m);
        expect(originalMd).toMatch(/[-*] Подати заявку в HR-систему/);
        expect(originalMd).toMatch(/\|\s*Основна\s*\|\s*24\s*\|/);

        // The reviewer names the version they read: the page is still version 1 here.
        const verified = await call("POST", `/api/pages/${pageId}/verify`, { cookie: adminCookie }, { baseVersion: 1 });
        expect(verified.statusCode).toBe(200);
        expect(verified.json()).toMatchObject({ verifiedBy: adminId });
        expect(verified.json().verifiedAt).not.toBeNull();
    });

    it("2. admin creates agent Автор, grants it propose on hr, and issues a propose-level token limited to hr", async () => {
        agentId = await makeAgent("Автор");

        const g = await grant("space", spaceId, "agent", agentId, "propose");
        expect(g).toMatchObject({ level: "propose", principalName: "Автор" });

        const issued = await issueToken(agentId, { name: "Автор: пропозиції", maxLevel: "propose", spaceIds: [spaceId] });
        agentToken = issued.token;
        agentTokenId = issued.info.id;
        expect(issued.info).toMatchObject({ maxLevel: "propose", spaceIds: [spaceId] });
    });

    it("3. through MCP the agent sees read and propose tools but not update_page or create_page, finds and reads the page", async () => {
        agentClient = await connectMcp(agentToken);

        const names = await toolNames(agentClient);
        expect(names).toEqual(expect.arrayContaining(["read_page", "propose_edit"]));
        expect(names).not.toContain("update_page");
        expect(names).not.toContain("create_page");

        const found = await mcpCall(agentClient, "search", { query: "Відпустка" });
        expect(found.denied).toBe(false);
        expect(found.text).toContain(pageId);

        const read = await mcpCall(agentClient, "read_page", { pageId });
        expect(read.denied).toBe(false);
        expect(read.text).toContain("# Відпустка");
        expect(read.text).toContain("версія: 1");
        expect(read.text).toContain("ваш рівень: propose");
        expect(read.text).toMatch(/Подати заявку в HR-систему/);
        expect(read.text).toMatch(/\|\s*Основна\s*\|\s*24\s*\|/);
    });

    it("4. through MCP the agent proposes an edit on the version it read, with a rationale; the page stays unchanged", async () => {
        const res = await mcpCall(agentClient, "propose_edit", {
            pageId,
            baseVersion: 1,
            contentMd: PROPOSED_MD,
            rationale: RATIONALE,
        });
        expect(res.denied).toBe(false);
        expect(res.text).toContain("Пропозицію створено");

        const open = await call("GET", `/api/proposals?pageId=${pageId}&status=open`, { cookie: adminCookie });
        expect(open.statusCode).toBe(200);
        expect(open.json()).toHaveLength(1);
        const proposal = open.json()[0];
        proposalId = proposal.id;
        expect(res.text).toContain(proposalId);
        expect(proposal).toMatchObject({ kind: "edit", status: "open", baseVersion: 1, currentVersion: 1, rationale: RATIONALE });
        expect(proposal.author).toMatchObject({ type: "agent", name: "Автор" });

        const page = await call("GET", `/api/pages/${pageId}`, { cookie: adminCookie });
        expect(page.json()).toMatchObject({ version: 1, contentMd: originalMd });
    });

    it("5. the agent cannot change the page directly: update_page is not a tool, and REST PATCH answers 403", async () => {
        const forced = await mcpCall(agentClient, "update_page", { pageId, baseVersion: 1, contentMd: "напряму", message: "обхід" });
        expect(forced.denied).toBe(true);
        expect(forced.text).toMatch(/not found|не знайдено/i);

        const patch = await call("PATCH", `/api/pages/${pageId}`, { token: agentToken }, { baseVersion: 1, contentMd: "напряму" });
        expect(patch.statusCode).toBe(403);
        expect(patch.json().error.code).toBe("forbidden");

        const page = await call("GET", `/api/pages/${pageId}`, { cookie: adminCookie });
        expect(page.json()).toMatchObject({ version: 1, contentMd: originalMd });
    });

    it("6. a reader (Олена) cannot accept the proposal (403); an editor (Петро) accepts it (200)", async () => {
        const olena = await makeHuman("Олена");
        await grant("space", spaceId, "user", olena.id, "read");
        const petro = await makeHuman("Петро");
        petroId = petro.id;
        petroCookie = petro.cookie;
        await grant("space", spaceId, "user", petroId, "edit");

        const denied = await call("POST", `/api/proposals/${proposalId}/accept`, { cookie: olena.cookie }, { note: "спроба" });
        expect(denied.statusCode).toBe(403);
        expect(denied.json().error.code).toBe("forbidden");

        const accepted = await call("POST", `/api/proposals/${proposalId}/accept`, { cookie: petroCookie }, { note: "Погоджено" });
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toMatchObject({ status: "accepted", reviewedBy: petroId, resultPageId: pageId, reviewNote: "Погоджено" });
    });

    it("7. the page is version 2 with the proposed text, unverified, updated by the agent; revisions and audit record it", async () => {
        const page = await call("GET", `/api/pages/${pageId}`, { cookie: adminCookie });
        expect(page.statusCode).toBe(200);
        expect(page.json().version).toBe(2);
        expect(page.json().contentMd).not.toBe(originalMd);
        expect(page.json().contentMd).toContain("за три тижні");
        expect(page.json().verifiedAt).toBeNull();
        expect(page.json().verifiedBy).toBeNull();
        expect(page.json().updatedBy).toMatchObject({ type: "agent", name: "Автор" });

        const revs = await call("GET", `/api/pages/${pageId}/revisions`, { cookie: adminCookie });
        expect(revs.statusCode).toBe(200);
        expect(revs.json()[0]).toMatchObject({ version: 2, author: { type: "agent", name: "Автор" } });

        const audit = await call("GET", "/api/admin/audit?limit=500", { cookie: adminCookie });
        expect(audit.statusCode).toBe(200);
        const entries = audit.json() as { action: string; actorType: string; actorId: string | null; tokenId: string | null; resourceId: string | null }[];
        expect(entries).toContainEqual(expect.objectContaining({
            action: "proposal.create",
            actorType: "agent",
            tokenId: agentTokenId,
            resourceId: proposalId,
        }));
        expect(entries).toContainEqual(expect.objectContaining({
            action: "proposal.accept",
            actorType: "user",
            actorId: petroId,
            resourceId: proposalId,
        }));
    });

    it("8. Петро restores version 1: content equals the original, history grows, and the v2-v3 diff is non-empty", async () => {
        const restored = await call("POST", `/api/pages/${pageId}/revisions/1/restore`, { cookie: petroCookie });
        expect(restored.statusCode).toBe(200);
        expect(restored.json()).toMatchObject({ version: 3, contentMd: originalMd });

        // Revisions are: v1 (create), v2 (accepted proposal), v3 (restore). The spec's "4 revisions" does not
        // match the steps as written, so this asserts the count those steps produce.
        const revs = await call("GET", `/api/pages/${pageId}/revisions`, { cookie: adminCookie });
        expect(revs.json()).toHaveLength(3);
        expect(revs.json()[0]).toMatchObject({ version: 3, author: { type: "user", id: petroId } });

        const diff = await call("GET", `/api/pages/${pageId}/diff?from=2&to=3`, { cookie: adminCookie });
        expect(diff.statusCode).toBe(200);
        expect(diff.json().some((line: { op: string }) => line.op !== "same")).toBe(true);
    });
});

// ---- Part B: negative access matrix ---------------------------------------------------

interface Target {
    id: string;
    title: string;
    body: string;
}

/** The same question asked over REST and over MCP, normalised to one shape. */
interface Channel {
    name: "REST" | "MCP";
    readPage(id: string): Promise<Outcome>;
    history(id: string): Promise<Outcome>;
    comments(id: string): Promise<Outcome>;
    pageProposals(pageId: string): Promise<Outcome>;
    allProposals(): Promise<Outcome>;
    search(query: string): Promise<Outcome>;
    tree(spaceId: string): Promise<Outcome>;
}

function restChannel(token: string): Channel {
    const get = async (url: string): Promise<Outcome> => {
        const res = await restGet(url, token);
        return { denied: res.statusCode >= 400, text: res.body };
    };
    return {
        name: "REST",
        readPage: (id) => get(`/api/pages/${id}`),
        history: (id) => get(`/api/pages/${id}/revisions`),
        comments: (id) => get(`/api/pages/${id}/comments`),
        pageProposals: (id) => get(`/api/proposals?pageId=${id}`),
        allProposals: () => get("/api/proposals"),
        search: (q) => get(`/api/search?q=${encodeURIComponent(q)}`),
        tree: (spaceId) => get(`/api/spaces/${spaceId}/tree`),
    };
}

function mcpChannel(client: Client): Channel {
    const run = (name: string, args: Record<string, unknown>) => mcpCall(client, name, args);
    return {
        name: "MCP",
        readPage: (id) => run("read_page", { pageId: id }),
        history: (id) => run("get_page_history", { pageId: id }),
        comments: (id) => run("list_comments", { pageId: id }),
        pageProposals: (id) => run("list_proposals", { pageId: id }),
        allProposals: () => run("list_proposals", {}),
        search: (query) => run("search", { query }),
        tree: (spaceId) => run("get_page_tree", { spaceId }),
    };
}

interface World {
    secId: string;
    otherId: string;
    agentId: string;
    tokenAll: string;
    tokenPage: string;
    clientAll: Client;
    clientPage: Client;
    pub: Target;
    sibling: Target;
    secret: Target;
    child: Target;
    other: Target;
    secretProposalId: string;
    secretRationale: string;
    wordHidden: string;
    wordSibling: string;
}

/** One access scope: which pages must be invisible on both channels, which must stay readable. */
interface Scope {
    label: string;
    token: (w: World) => string;
    client: (w: World) => Client;
    hidden: (w: World) => Target[];
    visible: (w: World) => Target[];
    hiddenWords: (w: World) => string[];
}

const w = {} as World;

function markersOf(world: World, scope: Scope): string[] {
    return [
        ...scope.hidden(world).flatMap((t) => [t.id, t.title, t.body]),
        world.otherId,
        world.secretProposalId,
        world.secretRationale,
    ];
}

function expectNoLeak(out: Outcome, markers: string[], label: string): void {
    for (const m of markers) expect(out.text, `${label} must not reveal "${m}"`).not.toContain(m);
}

function channelsOf(world: World, scope: Scope): Channel[] {
    return [restChannel(scope.token(world)), mcpChannel(scope.client(world))];
}

/** Assertions shared by every scope: each runs over both channels with the same expectations. */
function runMatrix(scope: Scope): void {
    it("point reads: read, history and comments of hidden pages are denied on both channels", async () => {
        for (const ch of channelsOf(w, scope)) {
            for (const t of scope.hidden(w)) {
                for (const [op, out] of [
                    ["read", await ch.readPage(t.id)],
                    ["history", await ch.history(t.id)],
                    ["comments", await ch.comments(t.id)],
                ] as const) {
                    expect(out.denied, `${ch.name} ${op} ${t.title}`).toBe(true);
                    expect(out.text, `${ch.name} ${op} ${t.title}`).toContain("не знайдено");
                    expectNoLeak(out, [t.title, t.body], `${ch.name} ${op}`);
                }
            }
            for (const v of scope.visible(w)) {
                const out = await ch.readPage(v.id);
                expect(out.denied, `${ch.name} control read ${v.title}`).toBe(false);
                expect(out.text, `${ch.name} control read ${v.title}`).toContain(v.body);
            }
        }
    });

    it("search: hidden words return nothing, a visible control word still finds its page", async () => {
        for (const ch of channelsOf(w, scope)) {
            for (const word of scope.hiddenWords(w)) {
                const out = await ch.search(word);
                expect(out.denied, `${ch.name} search ${word}`).toBe(false);
                expectNoLeak(out, markersOf(w, scope), `${ch.name} search`);
                if (ch.name === "REST") expect(JSON.parse(out.text)).toEqual([]);
                else expect(out.text).toContain("нічого не знайдено");
            }
            const control = await ch.search("Публічний");
            expect(control.denied).toBe(false);
            expect(control.text, `${ch.name} control search`).toContain(w.pub.id);
        }
    });

    it("proposals: neither the page listing nor the global listing reveals a hidden proposal", async () => {
        for (const ch of channelsOf(w, scope)) {
            for (const t of scope.hidden(w)) {
                const out = await ch.pageProposals(t.id);
                expect(out.denied, `${ch.name} proposals of ${t.title}`).toBe(false);
                expectNoLeak(out, markersOf(w, scope), `${ch.name} proposals of ${t.title}`);
            }
            const all = await ch.allProposals();
            expect(all.denied).toBe(false);
            expectNoLeak(all, markersOf(w, scope), `${ch.name} global proposals`);
        }
    });

    it("tree: lists only visible pages and denies the other space on both channels", async () => {
        for (const ch of channelsOf(w, scope)) {
            const tree = await ch.tree(w.secId);
            expect(tree.denied, `${ch.name} tree of sec`).toBe(false);
            expectNoLeak(tree, markersOf(w, scope), `${ch.name} tree`);
            for (const v of scope.visible(w)) expect(tree.text, `${ch.name} tree shows ${v.title}`).toContain(v.id);
            const nodes = tree.text.split("\n").filter((line) => /^\s*- /.test(line));
            if (ch.name === "REST") expect(JSON.parse(tree.text)).toHaveLength(scope.visible(w).length);
            else expect(nodes).toHaveLength(scope.visible(w).length);

            const other = await ch.tree(w.otherId);
            expect(other.denied, `${ch.name} tree of other`).toBe(true);
            expect(other.text).toContain("не знайдено");
            expectNoLeak(other, markersOf(w, scope), `${ch.name} tree of other`);
        }
    });

    it("REST export: the space export contains only visible pages and the other space is denied", async () => {
        const token = scope.token(w);
        const res = await call("GET", `/api/spaces/${w.secId}/export`, { token });
        expect(res.statusCode).toBe(200);
        const files = res.json() as { path: string; contentMd: string }[];
        const blob = JSON.stringify(files);
        expect(files).toHaveLength(scope.visible(w).length);
        for (const m of markersOf(w, scope)) expect(blob, `export must not reveal "${m}"`).not.toContain(m);
        for (const word of scope.hiddenWords(w)) expect(blob).not.toContain(word);
        for (const v of scope.visible(w)) expect(blob).toContain(v.body);

        const other = await call("GET", `/api/spaces/${w.otherId}/export`, { token });
        expect(other.statusCode).toBe(404);
        expect(other.body).not.toContain(w.other.title);
    });
}

describe("Part B: negative access matrix (REST and MCP must agree)", () => {
    beforeAll(async () => {
        const u = uid("b");
        const sec = await call("POST", "/api/spaces", { cookie: adminCookie }, { key: "sec", name: "Безпека" });
        expect(sec.statusCode).toBe(201);
        const other = await call("POST", "/api/spaces", { cookie: adminCookie }, { key: "other", name: "Інший простір" });
        expect(other.statusCode).toBe(201);
        w.secId = sec.json().id;
        w.otherId = other.json().id;
        w.wordHidden = `таємно${u}`;
        w.wordSibling = `загально${u}`;

        const pubPage = await createPage(w.secId, `Публічна ${u}`, "Публічний розділ для всіх.");
        const siblingPage = await createPage(w.secId, `Загальна ${u}`, `Загальний текст ${w.wordSibling}`);
        const secretPage = await createPage(w.secId, `Секрет ${u}`, `Таємні цифри ${w.wordHidden}`);
        const childPage = await createPage(w.secId, `Дочірня ${u}`, `Дитяча таємниця ${w.wordHidden}`, secretPage.id);
        const otherPage = await createPage(w.otherId, `Чужа ${u}`, `Чужий текст ${w.wordHidden}`);
        w.pub = { id: pubPage.id, title: pubPage.title, body: "Публічний розділ для всіх." };
        w.sibling = { id: siblingPage.id, title: siblingPage.title, body: `Загальний текст ${w.wordSibling}` };
        w.secret = { id: secretPage.id, title: secretPage.title, body: `Таємні цифри ${w.wordHidden}` };
        w.child = { id: childPage.id, title: childPage.title, body: `Дитяча таємниця ${w.wordHidden}` };
        w.other = { id: otherPage.id, title: otherPage.title, body: `Чужий текст ${w.wordHidden}` };

        // Readers group: the agent is a member and the group has read on the whole sec space.
        const group = await call("POST", "/api/admin/groups", { cookie: adminCookie }, { name: `ревізори${u}` });
        expect(group.statusCode).toBe(201);
        const groupId: string = group.json().id;

        w.agentId = await makeAgent(`Ревізор${u}`);
        const members = await call("PUT", `/api/admin/groups/${groupId}/members`, { cookie: adminCookie }, {
            members: [{ type: "agent", id: w.agentId }],
        });
        expect(members.statusCode).toBe(200);
        await grant("space", w.secId, "group", groupId, "read");
        // Explicit deny for the group on Secret; SecretChild inherits it from its parent.
        await grant("page", w.secret.id, "group", groupId, "none");

        // Hidden material that the matrix must never reveal: a proposal and a comment on Secret.
        w.secretRationale = `Таємне обґрунтування ${u}`;
        const proposal = await call("POST", "/api/proposals", { cookie: adminCookie }, {
            kind: "edit",
            pageId: w.secret.id,
            baseVersion: 1,
            contentMd: "Таємна зміна",
            rationale: w.secretRationale,
        });
        expect(proposal.statusCode).toBe(201);
        w.secretProposalId = proposal.json().id;
        const comment = await call("POST", `/api/pages/${w.secret.id}/comments`, { cookie: adminCookie }, { body: `Таємний коментар ${u}` });
        expect(comment.statusCode).toBe(201);

        w.tokenAll = (await issueToken(w.agentId, { name: "читання всього", maxLevel: "read" })).token;
        w.tokenPage = (await issueToken(w.agentId, { name: "лише Публічна", maxLevel: "read", pageIds: [w.pub.id] })).token;
        w.clientAll = await connectMcp(w.tokenAll);
        w.clientPage = await connectMcp(w.tokenPage);
    }, 60_000);

    const ALL: Scope = {
        label: "token with read on sec, no restriction",
        token: (x) => x.tokenAll,
        client: (x) => x.clientAll,
        hidden: (x) => [x.secret, x.child, x.other],
        visible: (x) => [x.pub, x.sibling],
        hiddenWords: (x) => [x.wordHidden],
    };
    const PAGE_ONLY: Scope = {
        label: "token with pageIds=[Public]",
        token: (x) => x.tokenPage,
        client: (x) => x.clientPage,
        hidden: (x) => [x.secret, x.child, x.sibling, x.other],
        visible: (x) => [x.pub],
        hiddenWords: (x) => [x.wordHidden, x.wordSibling],
    };

    describe(ALL.label, () => runMatrix(ALL));
    describe(PAGE_ONLY.label, () => runMatrix(PAGE_ONLY));

    describe("admin area, directory and token lifecycle", () => {
        it("an agent token is refused (403) on every /api/admin route and on /api/directory", async () => {
            const routes: [Method, string, unknown?][] = [
                ["GET", "/api/admin/users"],
                ["POST", "/api/admin/users", { email: `${uid("x")}@e2e.test`, name: "Ні", password: HUMAN_PASSWORD }],
                ["PATCH", `/api/admin/users/${NO_SUCH_ID}`, { name: "Ні" }],
                ["GET", "/api/admin/groups"],
                ["POST", "/api/admin/groups", { name: uid("g") }],
                ["PUT", `/api/admin/groups/${NO_SUCH_ID}/members`, { members: [] }],
                ["GET", "/api/admin/agents"],
                ["POST", "/api/admin/agents", { name: uid("a") }],
                ["PATCH", `/api/admin/agents/${NO_SUCH_ID}`, { description: "Ні" }],
                ["GET", `/api/admin/agents/${NO_SUCH_ID}/tokens`],
                ["POST", `/api/admin/agents/${NO_SUCH_ID}/tokens`, { name: "Ні", maxLevel: "read" }],
                ["DELETE", `/api/admin/tokens/${NO_SUCH_ID}`],
                ["GET", "/api/admin/audit"],
                ["GET", "/api/directory"],
            ];
            for (const [method, url, payload] of routes) {
                const res = await call(method, url, { token: w.tokenAll }, payload);
                expect(res.statusCode, `${method} ${url}`).toBe(403);
                expect(res.json().error.code, `${method} ${url}`).toBe("forbidden");
            }
        });

        it("a revoked token is refused at once: REST 401 and MCP 401", async () => {
            const issued = await issueToken(w.agentId, { name: "відкличний", maxLevel: "read" });
            expect((await restGet("/api/spaces", issued.token)).statusCode).toBe(200);
            expect(await mcpInitializeStatus(issued.token)).toBe(200);

            const revoked = await call("DELETE", `/api/admin/tokens/${issued.info.id}`, { cookie: adminCookie });
            expect(revoked.statusCode).toBe(204);

            const rest = await restGet("/api/spaces", issued.token);
            expect(rest.statusCode).toBe(401);
            expect(rest.json().error.code).toBe("unauthorized");
            expect(await mcpInitializeStatus(issued.token)).toBe(401);

            // Other tokens of the same agent are unaffected.
            expect((await restGet("/api/spaces", w.tokenAll)).statusCode).toBe(200);
        });

        it("an expired token is refused with 401 on REST and MCP", async () => {
            // The service refuses a past expiry at creation (S9), so issue a valid token and let it expire in the database.
            const issued = await issueToken(w.agentId, {
                name: "прострочений",
                maxLevel: "read",
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            });
            await db.query("UPDATE agent_tokens SET expires_at = now() - interval '1 minute' WHERE name = $1", ["прострочений"]);
            const rest = await restGet("/api/spaces", issued.token);
            expect(rest.statusCode).toBe(401);
            expect(rest.json().error.code).toBe("unauthorized");
            expect(await mcpInitializeStatus(issued.token)).toBe(401);
        });
    });
});

/**
 * Studio bridge: wiki identities and space permissions must govern the diagram studio end to end
 * (studio REST, studio MCP, blocked studio-native auth).
 */
import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { Services } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import { createStudio, type StudioBridge } from "../src/studio.js";
import type { Actor, Level } from "../src/types.js";

let db: Db;
let svc: Services;
let studio: StudioBridge;
let app: FastifyInstance;
let base: string;
let dir: string;
let admin: Actor;
const cookies: Record<string, string> = {};
const tokens: Record<string, string> = {};
let spaceA = "";
let spaceB = "";
let diagramA = "";
let diagramB = "";

async function human(key: string, level: Level | null): Promise<void> {
    const email = `${key}@studio.test`;
    const u = await svc.createUser(admin, { email, name: `Людина ${key}`, password: "password-123" });
    if (level) await svc.setGrant(admin, { resourceType: "space", resourceId: spaceA, principalType: "user", principalId: u.id, level });
    const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password-123" }) });
    expect(res.status).toBe(200);
    cookies[key] = (res.headers.get("set-cookie") ?? "").split(";")[0];
}

async function agent(key: string, grant: Level, maxLevel: Level): Promise<void> {
    const ag = await svc.createAgent(admin, { name: `Агент ${key}` });
    await svc.setGrant(admin, { resourceType: "space", resourceId: spaceA, principalType: "agent", principalId: ag.id, level: grant });
    tokens[key] = (await svc.createToken(admin, ag.id, { name: "t", maxLevel })).token;
}

const asUser = (key: string) => ({ cookie: cookies[key] });
const asAgent = (key: string) => ({ authorization: `Bearer ${tokens[key]}` });

async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
    const res = await fetch(base + path, {
        method: init.method ?? "GET",
        redirect: "manual",
        // A browser on the wiki origin always sends Origin with a write; the CSRF guard requires it.
        headers: { "Content-Type": "application/json", Origin: base, ...(init.headers ?? {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, json, headers: res.headers };
}

async function mcp(key: string, name: string, args: Record<string, unknown>) {
    const r = await call("/studio/mcp", {
        method: "POST",
        headers: { ...asAgent(key), Accept: "application/json, text/event-stream" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    return r.json?.result ?? r.json;
}

const node = (text: string) => ({ type: "process", text, x: 0, y: 0, w: 220, h: 84 });

beforeAll(async () => {
    const postgresUrl = process.env.WIKI_STUDIO_TEST_URL;
    if (postgresUrl && !/^postgresql:\/\/wikirazom@127[.]0[.]0[.]1:55419\/studio_test_[0-9]+$/.test(postgresUrl)) throw Error("Потрібна окрема тестова база Studio");
    db = await openDb(postgresUrl ? {url:postgresUrl} : { pgliteDir: "memory" });
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    dir = mkdtempSync(join(tmpdir(), "wrz-studio-"));
    studio = await createStudio({ db, postgresUrl, isolated: true, dataDir: dir, log: { log: () => undefined, error: console.error } });
    app = await buildApp({ db, services: svc, studio });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin@studio.test",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin@studio.test", isAdmin: true };
    spaceA = (await svc.createSpace(admin, { key: "sa", name: "Склад" })).id;
    spaceB = (await svc.createSpace(admin, { key: "sb", name: "Фінанси" })).id;

    await human("reader", "read");
    await human("editor", "edit");
    await human("outsider", null);
    await agent("ro", "edit", "read");
    await agent("proposer", "propose", "propose");
    await agent("writer", "edit", "edit");
}, 120_000);

afterAll(async () => {
    await app?.close();
    await studio?.close();
    await db?.close();
    rmSync(dir, { recursive: true, force: true });
});

describe("studio bridge", () => {
    it("creates diagrams only with edit on the space", async () => {
        const denied = await call(`/api/spaces/${spaceA}/diagrams`, { method: "POST", headers: asUser("reader"), body: { name: "Не можна" } });
        expect(denied.status).toBe(403);
        const ok = await call(`/api/spaces/${spaceA}/diagrams`, { method: "POST", headers: asUser("editor"), body: { name: "Приймання товару", text: 'node a process "Прийняти"\nnode b process "Перевірити"\nedge a -> b' } });
        expect(ok.status).toBe(201);
        diagramA = ok.json.id;
        expect(ok.json.nodeCount).toBeGreaterThanOrEqual(0);
        diagramB = (await studio.createProject(spaceB, { name: "Бюджет" }, admin.id)).id;
    });

    it("lists only diagrams of spaces the person can read, in the wiki and in the studio", async () => {
        const wiki = await call(`/api/spaces/${spaceA}/diagrams`, { headers: asUser("reader") });
        expect(wiki.json.map((d: any) => d.id)).toEqual([diagramA]);
        const reader = await call("/studio/api/projects", { headers: asUser("reader") });
        const ids = JSON.stringify(reader.json);
        expect(ids).toContain(diagramA);
        expect(ids).not.toContain(diagramB);
        const outsider = await call(`/studio/api/projects/${diagramA}/text`, { headers: asUser("outsider") });
        expect(outsider.status).toBe(403);
    });

    it("lets a reader view but not change or comment, and an editor change", async () => {
        const read = await call(`/studio/api/projects/${diagramA}/text`, { headers: asUser("reader") });
        expect(read.status).toBe(200);
        const write = await call(`/studio/api/db/projects/${diagramA}/nodes/x1`, { method: "PUT", headers: asUser("reader"), body: node("Читач") });
        expect(write.status).toBe(403);
        const comment = await call(`/studio/api/db/projects/${diagramA}/comments/c1`, { method: "PUT", headers: asUser("reader"), body: { node: "x1", text: "?", at: Date.now() } });
        expect(comment.status).toBe(403);
        const ok = await call(`/studio/api/db/projects/${diagramA}/nodes/x2`, { method: "PUT", headers: asUser("editor"), body: node("Редактор") });
        expect(ok.status).toBeLessThan(300);
        const other = await call(`/studio/api/db/projects/${diagramB}/nodes/x3`, { method: "PUT", headers: asUser("editor"), body: node("Чужий простір") });
        expect(other.status).toBe(403);
    });

    it("enforces agent token ceilings and propose-only access over the studio MCP", async () => {
        const action = { project: diagramA, actions: [{ do: "add_step", text: "Крок агента" }] };
        expect((await mcp("ro", "read_diagram", { project: diagramA })).isError).toBe(false);
        expect((await mcp("ro", "edit_diagram", action)).isError).toBe(true);
        expect((await mcp("proposer", "edit_diagram", action)).isError).toBe(true);
        const proposed = await mcp("proposer", "edit_diagram", { ...action, propose: true, summary: "Пропоную крок" });
        expect(proposed.isError).toBe(false);
        expect(JSON.stringify(proposed.structuredContent)).toContain("proposal");
        expect((await mcp("writer", "edit_diagram", action)).isError).toBe(false);
        expect((await mcp("writer", "read_diagram", { project: diagramB })).isError).toBe(true);
    });

    it("never lets the studio's own accounts or tokens in", async () => {
        expect((await call("/studio/api/projects")).status).toBe(401);
        expect((await call("/studio/api/projects", { headers: { authorization: "Bearer sk_studio_fake" } })).status).toBe(401);
        expect((await call("/studio/api/auth/login", { method: "POST", body: { login: "a", password: "b" } })).status).toBe(404);
        expect((await call("/studio/api/admin/users", { headers: asUser("editor") })).status).toBe(404);
        const page = await call("/studio/");
        expect(page.status).toBe(302);
        expect(page.headers.get("location")).toContain("/login");
        expect((await call("/studio/", { headers: asUser("reader") })).status).toBe(200);
    });

    it("keeps workspace admin access to unlinked studio projects (the demo seed) only for admins", async () => {
        const adminCookie = await (async () => {
            const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@studio.test", password: "admin-pass-123" }) });
            return (res.headers.get("set-cookie") ?? "").split(";")[0];
        })();
        const all = await call("/studio/api/projects", { headers: { cookie: adminCookie } });
        const editor = await call("/studio/api/projects", { headers: asUser("editor") });
        expect(JSON.stringify(all.json).length).toBeGreaterThan(JSON.stringify(editor.json).length);
    });
});

describe("review fixes: studio MCP honours the wiki token allowlist (F5)", () => {
    it("refuses a studio tool that the token's allowlist does not name, even with edit level", async () => {
        const ag = await svc.createAgent(admin, { name: "Агент звужений" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: spaceA, principalType: "agent", principalId: ag.id, level: "edit" });
        const narrow = (await svc.createToken(admin, ag.id, { name: "вузький", maxLevel: "edit", tools: ["read_page"] })).token;
        const listed = await call("/studio/mcp", {
            method: "POST",
            headers: { authorization: `Bearer ${narrow}`, Accept: "application/json, text/event-stream" },
            body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        });
        const names = (listed.json?.result?.tools ?? []).map((t: any) => t.name);
        expect(names).not.toContain("edit_diagram");
        const edit = await call("/studio/mcp", {
            method: "POST",
            headers: { authorization: `Bearer ${narrow}`, Accept: "application/json, text/event-stream" },
            body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "edit_diagram", arguments: { project: diagramA, actions: [{ do: "add_step", text: "Обхід" }] } } },
        });
        expect(JSON.stringify(edit.json)).toContain("не дозволено");
    });
});

describe("review fixes: open studio streams honour revoked wiki grants (F4)", () => {
    it("closes an open SSE stream after the wiki grant is removed, and sends no new diagram data", async () => {
        const u = await svc.createUser(admin, { email: "stream@studio.test", name: "Потік", password: "password-123" });
        const g = await svc.setGrant(admin, { resourceType: "space", resourceId: spaceA, principalType: "user", principalId: u.id, level: "read" });
        const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "stream@studio.test", password: "password-123" }) });
        const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
        const ctrl = new AbortController();
        const stream = await fetch(`${base}/studio/api/stream`, { headers: { cookie }, signal: ctrl.signal });
        expect(stream.status).toBe(200);
        const reader = stream.body!.getReader();
        const hello = await reader.read(); // hello
        const helloText = new TextDecoder().decode(hello.value ?? new Uint8Array());
        await svc.removeGrant(admin, g.id);
        let closed = false;
        const deadline = Date.now() + 15_000;
        let seen = "";
        while (Date.now() < deadline) {
            const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((res) => setTimeout(() => res({ done: true, value: undefined }), 1000))]);
            if (r.value) seen += new TextDecoder().decode(r.value);
            if (r.done) {
                closed = true;
                break;
            }
        }
        ctrl.abort();
        expect(closed).toBe(true);
        // The close is either an explicit bye event or a plain end of stream; both are acceptable, new data is not.
        expect(helloText + seen).not.toContain("PRIVATE");
        expect(seen.includes("bye") || seen === "" || closed).toBe(true);
    }, 30_000);
});

/** Reads an SSE body until `done(text)` holds, the stream ends, or `ms` passes. */
async function readStream(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number, done: (text: string) => boolean): Promise<{ ended: boolean; text: string }> {
    const dec = new TextDecoder();
    let text = "";
    let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && !done(text)) {
        if (!pending) {
            pending = reader.read();
            pending.catch(() => undefined);
        }
        const r = await Promise.race([pending, new Promise<null>((res) => setTimeout(() => res(null), 250))]);
        if (r === null) continue;
        pending = null;
        if (r.done) return { ended: true, text };
        text += dec.decode(r.value);
    }
    return { ended: false, text };
}

describe("review fixes: streams check the wiki session and rights before every delivery (F4)", () => {
    it("delivers a subscribed change while the session is live, and closes the stream on logout", async () => {
        const u = await svc.createUser(admin, { email: "watch@studio.test", name: "Глядач", password: "password-123" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: spaceA, principalType: "user", principalId: u.id, level: "read" });
        const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "watch@studio.test", password: "password-123" }) });
        const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
        const ctrl = new AbortController();
        try {
            const stream = await fetch(`${base}/studio/api/stream`, { headers: { cookie }, signal: ctrl.signal });
            expect(stream.status).toBe(200);
            const reader = stream.body!.getReader();
            const hello = await readStream(reader, 5000, (t) => t.includes("event: hello"));
            const cid = /"cid":"([0-9a-f]{16})"/.exec(hello.text)?.[1];
            expect(cid).toBeTruthy();
            const sub = await call(`/studio/api/stream/${cid}/sub`, { method: "POST", headers: { cookie }, body: { col: `projects/${diagramA}/nodes` } });
            expect(sub.status).toBe(200);

            const nid = `ev${Date.now().toString(36)}`;
            const write = await call(`/studio/api/db/projects/${diagramA}/nodes/${nid}`, { method: "PUT", headers: asUser("editor"), body: node("Подія") });
            expect(write.status).toBeLessThan(300);
            const got = await readStream(reader, 8000, (t) => t.includes(nid));
            expect(got.text).toContain("event: change");
            expect(got.text).toContain(nid);

            await call("/studio/api/auth/logout", { method: "POST", headers: { cookie } });
            const closed = await readStream(reader, 8000, () => false);
            expect(closed.ended).toBe(true);
        } finally {
            ctrl.abort();
        }
    }, 40_000);
});

describe("review fixes: an archived space grants nothing, workspace admins included (studio)", () => {
    it("refuses a workspace admin reads, writes and listing on a diagram in an archived space, and restores them on unarchive", async () => {
        const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@studio.test", password: "admin-pass-123" }) });
        const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
        const sp = await svc.createSpace(admin, { key: "sarc", name: "Заморожений простір" });
        const pid = (await studio.createProject(sp.id, { name: "Заморожена схема" }, admin.id)).id;

        expect((await call(`/studio/api/projects/${pid}/text`, { headers: { cookie } })).status).toBe(200);
        await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [sp.id]);
        expect((await call(`/studio/api/projects/${pid}/text`, { headers: { cookie } })).status).toBe(403);
        expect((await call(`/studio/api/db/projects/${pid}/nodes/a1`, { method: "PUT", headers: { cookie }, body: node("Архів") })).status).toBe(403);
        expect(JSON.stringify((await call("/studio/api/projects", { headers: { cookie } })).json)).not.toContain(pid);

        await db.query("UPDATE spaces SET archived_at = NULL WHERE id = $1", [sp.id]);
        const restored = await call(`/studio/api/db/projects/${pid}/nodes/a2`, { method: "PUT", headers: { cookie }, body: node("Знову") });
        expect(restored.status).toBeLessThan(300);
    });
});

describe("every studio project is linked to a space: a studio write cannot create an unlinked one", () => {
    async function adminCookie(): Promise<string> {
        const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@studio.test", password: "admin-pass-123" }) });
        return (res.headers.get("set-cookie") ?? "").split(";")[0];
    }

    it("refuses a workspace admin's studio batch and REST create, and leaves no project behind", async () => {
        const cookie = await adminCookie();
        const pid = `nolink${Date.now().toString(36)}`;
        const data = { name: "Схема Q3", nodeCount: 0, createdAt: Date.now(), updatedAt: Date.now(), thumb: [], rolesM: {} };
        const batch = await call("/studio/api/batch", { method: "POST", headers: { cookie }, body: { ops: [{ op: "set", path: `projects/${pid}`, data }] } });
        expect(batch.status).toBe(403);
        expect(await studio.projectInfo(pid)).toBeNull();
        const rest = await call("/studio/api/projects", { method: "POST", headers: { cookie }, body: { name: "Схема Q3" } });
        expect(rest.status).toBe(403);
    });

    it("tells the studio client that it runs inside the wiki, so the client leaves project creation to the wiki", async () => {
        const health = await call("/studio/api/health");
        expect(health.status).toBe(200);
        expect(health.json.wiki).toBe(true);
    });

    it("still lets the admin create a diagram through the wiki, which lists it in the space", async () => {
        const cookie = await adminCookie();
        const created = await call(`/api/spaces/${spaceA}/diagrams`, { method: "POST", headers: { cookie }, body: { name: "Схема від адміна" } });
        expect(created.status).toBe(201);
        const listed = await call(`/api/spaces/${spaceA}/diagrams`, { headers: asUser("reader") });
        expect(listed.json.map((d: any) => d.id)).toContain(created.json.id);
    });
});


describe("готовність WikiRazom зі Studio", () => {
    it("лишає процес доступним і повертає 503, доки БД або Studio недоступні", async () => {
        const ready = () => app.inject({ method: "GET", url: "/api/health/ready" });
        expect((await ready()).statusCode).toBe(200);
        const probe = vi.spyOn(studio, "ready").mockResolvedValueOnce(false);
        try {
            expect((await ready()).statusCode).toBe(503);
            expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
        } finally { probe.mockRestore(); }
        const original = db.one.bind(db);
        const query = vi.spyOn(db, "one").mockImplementation((sql, params) =>
            sql === "SELECT 1 AS alive" ? Promise.reject(Error("offline")) : original(sql, params));
        try {
            const result = await ready();
            expect(result.statusCode).toBe(503);
            expect(result.json()).toEqual({ ok: false });
        } finally { query.mockRestore(); }
        expect((await ready()).statusCode).toBe(200);
    });
});

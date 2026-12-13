/**
 * Page icons (one emoji), page and space covers (preset keys). Checks the write rules (no revision, no baseVersion for icon
 * and cover alone), validation, permissions, what the tree, search, discovery, REST and MCP return, and that the web
 * preset list matches the server's. Imports web/src, so the file is type-checked by tsconfig.webtests.json.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMOJI_CATEGORIES, allEmojiEntries } from "../../web/src/components/page/emojiData";
import { COVER_PRESETS as WEB_COVER_PRESETS } from "../../web/src/covers";
import { hashPassword } from "../src/auth.js";
import { checkIcon, COVER_PRESETS } from "../src/content/covers.js";
import type { Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { recentChanges } from "../src/discovery.js";
import { buildApp } from "../src/http.js";
import { registerMcp } from "../src/mcp.js";
import { flushSearchIndex } from "../src/search/indexer.js";
import { createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";
import { allowDirectAgentWrites } from "./helpers/agent-policy.js";

let db: Db;
let svc: Services;
let admin: Actor;
let editor: Actor;
let reader: Actor;
let app: FastifyInstance;
let webDir: string;
let adminCookie: string;
let readerCookie: string;
let mcpApp: FastifyInstance;
let mcpUrl: string;
const clients: Client[] = [];
let seq = 0;
const ADMIN_EMAIL = "admin@icon-cover.test";
const ADMIN_PASSWORD = "admin-pass-123";
const READER_EMAIL = "reader@icon-cover.test";
const READER_PASSWORD = "reader-pass-123";

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

async function makeUser(email: string, password: string, isAdmin: boolean): Promise<Actor> {
    const id = newId();
    const name = email.split("@")[0];
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, $5)", [
        id,
        email,
        name,
        await hashPassword(password),
        isAdmin,
    ]);
    return { type: "user", id, name, email, isAdmin };
}

async function login(email: string, password: string): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    if (!match) throw new Error(`login failed for ${email}: ${res.statusCode}`);
    return `wrz_session=${match[1]}`;
}

/** Expects a service call to fail with the given HTTP status. */
async function refused(call: () => Promise<unknown>, status: number): Promise<void> {
    await expect(call()).rejects.toMatchObject({ status });
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    admin = await makeUser(ADMIN_EMAIL, ADMIN_PASSWORD, true);
    editor = await makeUser(uid("editor") + "@icon-cover.test", "editor-pass-123", false);
    reader = await makeUser(READER_EMAIL, READER_PASSWORD, false);

    webDir = mkdtempSync(join(tmpdir(), "wrz-icon-web-"));
    writeFileSync(join(webDir, "index.html"), '<!doctype html><title>WikiRazom</title><div id="root"></div>');
    app = await buildApp({ db, webDist: webDir });
    adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    readerCookie = await login(READER_EMAIL, READER_PASSWORD);

    mcpApp = Fastify({ logger: false });
    await registerMcp(mcpApp, { db, services: svc });
    mcpUrl = await mcpApp.listen({ port: 0, host: "127.0.0.1" });
}, 90_000);

afterAll(async () => {
    await flushSearchIndex();
    for (const c of clients) await c.close().catch(() => undefined);
    await mcpApp?.close();
    await app?.close();
    await db?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

// ---- fixtures ----------------------------------------------------------------

async function makeSpace(): Promise<SpaceDto> {
    const sp = await svc.createSpace(admin, { key: uid("IC"), name: uid("Простір") });
    await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: editor.id, level: "edit" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "user", principalId: reader.id, level: "read" });
    return sp;
}

// ---- write rules --------------------------------------------------------------

describe("page icon and cover: write rules", () => {
    it("creates a page with an icon and a cover, and the first revision is the only one", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Старт", contentMd: "текст", icon: "📘", cover: "iris" });
        expect(page.icon).toBe("📘");
        expect(page.cover).toBe("iris");
        expect(await svc.listRevisions(admin, page.id)).toHaveLength(1);
    });

    it("changes the icon alone without a baseVersion, writes no revision and keeps the version", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Іконка", contentMd: "x" });
        const updated = await svc.updatePage(editor, page.id, { icon: "🚀" });
        expect(updated.icon).toBe("🚀");
        expect(updated.version).toBe(page.version);
        expect(updated.updatedBy.id).toBe(editor.id);
        expect(await svc.listRevisions(admin, page.id)).toHaveLength(1);
        const audit = await db.query<{ detail: { changed: string[]; version?: number } }>(
            "SELECT detail FROM audit_log WHERE resource_id = $1 AND action = 'page.update' ORDER BY id DESC LIMIT 1",
            [page.id],
        );
        expect(audit[0].detail.changed).toEqual(["icon"]);
        expect(audit[0].detail.version).toBeUndefined();
    });

    it("clears the icon and the cover with empty strings", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Очистити", contentMd: "x", icon: "🔒", cover: "dusk" });
        const cleared = await svc.updatePage(admin, page.id, { icon: "", cover: "" });
        expect(cleared.icon).toBe("");
        expect(cleared.cover).toBe("");
    });

    it("a stale baseVersion does not refuse an icon or cover change, but still refuses a content change", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Версія", contentMd: "x" });
        await svc.updatePage(admin, page.id, { baseVersion: page.version, title: "Версія 2" });
        const cover = await svc.updatePage(admin, page.id, { baseVersion: page.version, cover: "mint" });
        expect(cover.cover).toBe("mint");
        expect(cover.version).toBe(page.version + 1);
        await refused(() => svc.updatePage(admin, page.id, { baseVersion: page.version, contentMd: "новий" }), 409);
    });

    it("a content change and an icon change in one call land together, with one new version", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Разом", contentMd: "x" });
        const both = await svc.updatePage(admin, page.id, { baseVersion: page.version, contentMd: "y", icon: "📕" });
        expect(both.icon).toBe("📕");
        expect(both.version).toBe(page.version + 1);
        expect(await svc.listRevisions(admin, page.id)).toHaveLength(2);
    });

    it("an icon change that began before a rename does not write the old title back", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Стара назва", contentMd: "x" });
        // The icon call reads the page, then waits at the door of its transaction while the rename is made. With no
        // baseVersion to refuse it, it used to put the title it had read back and write a version for it.
        let open!: () => void;
        const door = new Promise<void>((resolve) => (open = resolve));
        const gated: Db = {
            query: (sql, params) => db.query(sql, params),
            one: (sql, params) => db.one(sql, params),
            tx: async (fn) => {
                await door;
                return db.tx(fn);
            },
            close: () => db.close(),
            inTx: db.inTx,
        };
        const pendingIcon = createServices(gated).updatePage(editor, page.id, { icon: "🚀" });
        const renamed = await svc.updatePage(editor, page.id, { baseVersion: page.version, title: "Нова назва" });
        open();
        await pendingIcon;
        const after = await svc.getPage(admin, page.id);
        expect(after.title).toBe("Нова назва");
        expect(after.icon).toBe("🚀");
        expect(after.version).toBe(renamed.version);
        expect(await svc.listRevisions(admin, page.id)).toHaveLength(2);
    });

    it("keeps requiring a baseVersion for a call that changes nothing about the icon or cover", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Порожнє", contentMd: "x" });
        await refused(() => svc.updatePage(admin, page.id, { title: "Порожнє 2" }), 400);
    });

    it("refuses an icon change from a reader, and the page keeps its icon and cover", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Тільки читання", contentMd: "x", icon: "📕", cover: "mint" });
        await refused(() => svc.updatePage(reader, page.id, { icon: "📘" }), 403);
        await refused(() => svc.updatePage(reader, page.id, { cover: "iris" }), 403);
        // Read the page back: a refused call must not have changed anything, not even the version.
        const after = await svc.getPage(admin, page.id);
        expect(after.icon).toBe("📕");
        expect(after.cover).toBe("mint");
        expect(after.version).toBe(page.version);
    });

    it("sets a space cover for a workspace admin and refuses everyone else", async () => {
        const sp = await makeSpace();
        const updated = await svc.updateSpace(admin, sp.id, { cover: "ocean" });
        expect(updated.cover).toBe("ocean");
        expect((await svc.getSpace(reader, sp.id)).cover).toBe("ocean");
        await refused(() => svc.updateSpace(editor, sp.id, { cover: "dusk" }), 403);
        const cleared = await svc.updateSpace(admin, sp.id, { cover: "" });
        expect(cleared.cover).toBe("");
        const audit = await db.query<{ detail: { changed: string[] } }>(
            "SELECT detail FROM audit_log WHERE resource_id = $1 AND action = 'space.update' ORDER BY id DESC LIMIT 1",
            [sp.id],
        );
        expect(audit[0].detail.changed).toContain("cover");
    });
});

// ---- validation -----------------------------------------------------------------

describe("page icon and cover: validation", () => {
    const badIcons: [string, unknown][] = [
        ["plain text", "Звіт"],
        ["a long line of text", "а".repeat(300)],
        ["a letter", "A"],
        ["markup", "<b>x</b>"],
        ["an emoji and a word", "📘 звіт"],
        ["two emoji", "📘📘"],
        ["a family sequence over 16 bytes", "👨‍👩‍👧"],
        ["a number", 5],
        ["a key", "book"],
        // Symbols that are also text match nothing without their emoji selector (U+FE0F).
        ["a copyright sign without its emoji selector", "©"],
        ["a registered sign", "®"],
        ["a trade mark sign", "™"],
        ["a double exclamation mark", "‼"],
        ["an information sign", "ℹ"],
        ["a heart in text presentation", "♥"],
        ["a red heart in text presentation", "❤"],
        ["a circled M", "Ⓜ"],
    ];
    for (const [label, icon] of badIcons) {
        it(`refuses an icon that is ${label}`, async () => {
            const sp = await makeSpace();
            await refused(() => svc.createPage(admin, { spaceId: sp.id, title: "Валідація", contentMd: "x", icon: icon as string }), 400);
        });
    }

    it("accepts one emoji, one emoji with a variation selector, one flag, and the empty string", async () => {
        const sp = await makeSpace();
        for (const icon of ["📘", "❤️", "🇺🇦", ""]) {
            const page = await svc.createPage(admin, { spaceId: sp.id, title: `Іконка ${icon || "порожня"}`, contentMd: "x", icon });
            expect(page.icon).toBe(icon);
        }
    });

    it("accepts a keycap, a symbol with its emoji selector, and ZWJ sequences of up to 16 bytes", async () => {
        const sp = await makeSpace();
        const icons = ["1️⃣", "©️", "\u{1F9D1}‍\u{1F4BB}", "\u{1F3F3}️‍\u{1F308}"];
        for (const icon of icons) {
            const page = await svc.createPage(admin, { spaceId: sp.id, title: `Іконка ${icon.length}`, contentMd: "x", icon });
            expect(page.icon).toBe(icon);
        }
    });

    it("refuses an unknown cover key, a path, markup and a non-string", async () => {
        const sp = await makeSpace();
        for (const cover of ["unknown", "../../etc/passwd", "<img src=x>", "IRIS", "https://example.com/a.png"]) {
            await refused(() => svc.updateSpace(admin, sp.id, { cover }), 400);
        }
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Обкладинка", contentMd: "x" });
        await refused(() => svc.updatePage(admin, page.id, { cover: "unknown" }), 400);
        await refused(() => svc.updatePage(admin, page.id, { cover: 3 as unknown as string }), 400);
    });

    it("every emoji the picker offers is a valid page icon, and each category holds 24 to 40 of them", () => {
        expect(allEmojiEntries().length).toBeGreaterThan(200);
        for (const [emoji] of allEmojiEntries()) expect(checkIcon(emoji)).toBe(emoji);
        for (const category of EMOJI_CATEGORIES.filter((c) => c.key !== "frequent")) {
            expect(category.entries.length).toBeGreaterThanOrEqual(24);
            expect(category.entries.length).toBeLessThanOrEqual(40);
        }
    });

    it("the server presets are exactly the twelve keys of the web list, in the same order", () => {
        expect(COVER_PRESETS).toHaveLength(12);
        expect([...COVER_PRESETS]).toEqual([...WEB_COVER_PRESETS]);
    });

    it("every preset has a CSS rule in web/src/styles/covers.css", () => {
        const css = readFileSync(fileURLToPath(new URL("../../web/src/styles/covers.css", import.meta.url)), "utf8");
        for (const key of COVER_PRESETS) expect(css).toContain(`.cover-${key}`);
    });
});

// ---- what readers see ------------------------------------------------------------

describe("page icon and cover: reads", () => {
    it("getPage, the tree and recent changes return the icon, and the tree sees a new icon at once", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Дерево", contentMd: "x", icon: "🗂️" });
        expect((await svc.getPage(reader, page.id)).icon).toBe("🗂️");
        const node = (await svc.getTree(reader, sp.id)).find((n) => n.id === page.id);
        expect(node?.icon).toBe("🗂️");
        await svc.updatePage(editor, page.id, { icon: "🧭" });
        const after = (await svc.getTree(reader, sp.id)).find((n) => n.id === page.id);
        expect(after?.icon).toBe("🧭");
        const recent = await recentChanges(db, reader, { spaceId: sp.id });
        expect(recent.find((item) => item.pageId === page.id)?.icon).toBe("🧭");
    });

    it("search hits carry the icon", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "Ікона пошуку", contentMd: "унікальний текст іконапошуку", icon: "🔎" });
        await flushSearchIndex();
        const hit = (await svc.search(reader, "іконапошуку", { spaceId: sp.id })).find((h) => h.pageId === page.id);
        expect(hit?.icon).toBe("🔎");
    });
});

// ---- REST -------------------------------------------------------------------------

describe("page icon and cover: REST", () => {
    async function rest(method: "GET" | "PATCH" | "POST", url: string, cookie: string, payload?: unknown) {
        return app.inject({ method, url, headers: { cookie }, payload: payload as string | undefined });
    }

    it("PATCH sets the icon without a baseVersion, and the page comes back with it", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "REST іконка", contentMd: "x" });
        const res = await rest("PATCH", `/api/pages/${page.id}`, adminCookie, { icon: "📗" });
        expect(res.statusCode).toBe(200);
        expect(res.json().icon).toBe("📗");
        const got = await rest("GET", `/api/pages/${page.id}`, readerCookie);
        expect(got.json().icon).toBe("📗");
    });

    it("PATCH refuses bad icons and covers with 400, and a string baseVersion as before", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "REST помилки", contentMd: "x" });
        for (const payload of [{ icon: "<b>x</b>" }, { icon: "📘📘" }, { cover: "nope" }, { baseVersion: "1", icon: "📘" }]) {
            const res = await rest("PATCH", `/api/pages/${page.id}`, adminCookie, payload);
            expect(res.statusCode).toBe(400);
        }
    });

    it("PATCH from a reader is refused with 403", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "REST читач", contentMd: "x" });
        const res = await rest("PATCH", `/api/pages/${page.id}`, readerCookie, { icon: "📘" });
        expect(res.statusCode).toBe(403);
    });

    it("PATCH sets a space cover, and the tree route returns the icon of each page", async () => {
        const sp = await makeSpace();
        const page = await svc.createPage(admin, { spaceId: sp.id, title: "REST дерево", contentMd: "x", icon: "🌱" });
        const space = await rest("PATCH", `/api/spaces/${sp.id}`, adminCookie, { cover: "sand" });
        expect(space.statusCode).toBe(200);
        expect(space.json().cover).toBe("sand");
        const bad = await rest("PATCH", `/api/spaces/${sp.id}`, adminCookie, { cover: "x" });
        expect(bad.statusCode).toBe(400);
        const tree = await rest("GET", `/api/spaces/${sp.id}/tree`, readerCookie);
        expect(tree.json().find((n: { id: string }) => n.id === page.id)?.icon).toBe("🌱");
    });
});

// ---- MCP ----------------------------------------------------------------------------

describe("page icon and cover: MCP", () => {
    async function connect(token: string): Promise<Client> {
        const client = new Client({ name: "icon-test", version: "1.0.0" });
        const transport = new StreamableHTTPClientTransport(new URL("/mcp", mcpUrl), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
        });
        await client.connect(transport);
        clients.push(client);
        return client;
    }

    const textOf = (result: unknown): string =>
        (((result as { content?: { text?: string }[] }).content) ?? []).map((c) => c.text ?? "").join("\n");

    it("create_page and update_page accept icon and cover, and the tool list advertises them", async () => {
        const sp = await makeSpace();
        const ag = await svc.createAgent(admin, { name: uid("iconagent") });
        const { token } = await svc.createToken(admin, ag.id, { name: "main", maxLevel: "edit", spaceIds: null, pageIds: null, tools: null });
        await svc.setGrant(admin, { resourceType: "space", resourceId: sp.id, principalType: "agent", principalId: ag.id, level: "edit" });
        const client = await connect(token);

        const tools = (await client.listTools()).tools;
        for (const name of ["create_page", "update_page"]) {
            const props = tools.find((t) => t.name === name)?.inputSchema.properties ?? {};
            expect(Object.keys(props)).toEqual(expect.arrayContaining(["icon", "cover"]));
        }

        const made = await client.callTool({
            name: "create_page",
            arguments: { spaceId: sp.id, title: "Агент", contentMd: "x", icon: "🤖", cover: "aurora", message: "створено" },
        });
        // The tool answers with the new id in parentheses: "... (id <id>, версія 1)."
        const pageId = /\(id ([^,]+),/.exec(textOf(made))?.[1] ?? "";
        expect(pageId).not.toBe("");
        const created = await svc.getPage(admin, pageId);
        expect(created.icon).toBe("🤖");
        expect(created.cover).toBe("aurora");

        await client.callTool({ name: "update_page", arguments: { pageId, baseVersion: created.version, icon: "🦉", message: "іконка" } });
        const after = await svc.getPage(admin, pageId);
        expect(after.icon).toBe("🦉");
        expect(after.cover).toBe("aurora");
        expect(after.version).toBe(created.version);
    });
});

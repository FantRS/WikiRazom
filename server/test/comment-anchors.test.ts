/**
 * Inline comment anchors: a comment may name the block it sits on and the quoted text. Covers storage and the cleaning of
 * the quote, the validation (400), permissions, the database work per call (unchanged by an anchor), the HTTP route and the
 * MCP tool. Comments without an anchor must keep working as before.
 */
import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import type { CommentDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { registerMcp } from "../src/mcp.js";
import { cleanAnchorQuote, createServices } from "../src/services.js";
import type { Actor } from "../src/types.js";

interface Counter {
    db: Db;
    count(): number;
    reset(): void;
}

/** Wraps a Db and counts round trips (a transaction counts once). */
function counting(inner: Db): Counter {
    let n = 0;
    const wrap = (d: Db): Db => ({
        query: (s, p) => {
            n++;
            return d.query(s, p);
        },
        one: (s, p) => {
            n++;
            return d.one(s, p);
        },
        tx: (fn) => {
            n++;
            return d.tx((t) => fn(wrap(t)));
        },
        close: () => d.close(),
    });
    return { db: wrap(inner), count: () => n, reset: () => (n = 0) };
}

/** Queries issued by one call, after a warm-up call of the same function (the access cache is warm). */
async function queriesOf<T>(c: Counter, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
    await fn();
    c.reset();
    const value = await fn();
    return { value, queries: c.count() };
}

let raw: Db;
let c: Counter;
let svc: Services;
let admin: Actor;
let app: FastifyInstance;
let mcpServer: FastifyInstance;
const mcpClients: Client[] = [];
let webDir: string;
let baseUrl: string;
let adminCookie: string;
let seq = 0;

/** Unique suffix so keys, names and emails never collide inside the shared in-memory database. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

const ADMIN_EMAIL = "admin@anchors.test";
const ADMIN_PASSWORD = "admin-pass-123";

beforeAll(async () => {
    raw = await openDb({ pgliteDir: "memory" });
    c = counting(raw);
    svc = createServices(c.db);
    await allowDirectAgentWrites(raw);
    const id = newId();
    await raw.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        ADMIN_EMAIL,
        "Адмін",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    admin = { type: "user", id, name: "Адмін", email: ADMIN_EMAIL, isAdmin: true };

    webDir = mkdtempSync(join(tmpdir(), "wrz-anchors-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>WikiRazom</title><div id=\"root\"></div>");
    app = await buildApp({ db: raw, webDist: webDir });

    const mcp = Fastify({ logger: false });
    await registerMcp(mcp, { db: raw, services: svc });
    mcpServer = mcp;
    baseUrl = await mcp.listen({ port: 0, host: "127.0.0.1" });
    adminCookie = (await login(ADMIN_EMAIL, ADMIN_PASSWORD)).cookie;
}, 60_000);

afterAll(async () => {
    for (const client of mcpClients) await client.close().catch(() => undefined);
    await mcpServer?.close();
    await app?.close();
    await raw?.close();
    if (webDir) rmSync(webDir, { recursive: true, force: true });
});

// ---- fixtures -----------------------------------------------------------------

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("AN"), name: uid("Простір") });
}

async function page(spaceId: string, contentMd = "# Текст\n\nПерший абзац тексту."): Promise<{ id: string }> {
    return svc.createPage(admin, { spaceId, parentId: null, title: uid("Сторінка"), contentMd });
}

async function login(email: string, password: string): Promise<{ cookie: string }> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
    const setCookie = res.headers["set-cookie"];
    const header = Array.isArray(setCookie) ? setCookie[0] : (setCookie ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return { cookie: match ? `wrz_session=${match[1]}` : "" };
}

/** A user with the given level on the space, plus a session cookie for HTTP calls. */
async function member(spaceId: string, level: "read" | "comment"): Promise<{ actor: Actor; cookie: string }> {
    const email = `${uid("m")}@anchors.test`;
    const u = await svc.createUser(admin, { email, name: uid("Людина"), password: "password-123" });
    await svc.setGrant(admin, { resourceType: "space", resourceId: spaceId, principalType: "user", principalId: u.id, level });
    const actor: Actor = { type: "user", id: u.id, name: u.name, email: u.email, isAdmin: false };
    return { actor, cookie: (await login(email, "password-123")).cookie };
}

const longText = (n: number, ch = "a"): string => ch.repeat(n);

// ---- storage and reads --------------------------------------------------------

describe("an anchored comment", () => {
    it("stores the block and the quote and returns both on create and on list", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const created = await svc.addComment(admin, pg.id, "Уточнити цифру", { blockId: "blk-1", quote: "Перший абзац тексту" });
        expect(created.anchor).toEqual({ blockId: "blk-1", quote: "Перший абзац тексту" });

        const listed = await svc.listComments(admin, pg.id);
        expect(listed.map((x) => x.anchor)).toEqual([{ blockId: "blk-1", quote: "Перший абзац тексту" }]);
    });

    it("keeps a comment without an anchor as before: anchor is null, and null or undefined means the same", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const plain = await svc.addComment(admin, pg.id, "Звичайний коментар");
        const explicitNull = await svc.addComment(admin, pg.id, "Ще один", null);
        expect(plain.anchor).toBeNull();
        expect(explicitNull.anchor).toBeNull();
        expect(plain).toMatchObject({ body: "Звичайний коментар", resolved: false, pageId: pg.id });
        expect((await svc.listComments(admin, pg.id)).every((x) => x.anchor === null)).toBe(true);
    });

    it("accepts a quote without a block (an agent quoting text), stored with a null block", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const dto = await svc.addComment(admin, pg.id, "Про цю фразу", { blockId: null, quote: "Перший абзац" });
        expect(dto.anchor).toEqual({ blockId: null, quote: "Перший абзац" });
    });
});

// ---- cleaning and validation --------------------------------------------------

describe("the quote is cleaned and checked", () => {
    it("turns line breaks and tabs into spaces, drops other control characters, collapses spaces and trims", () => {
        expect(cleanAnchorQuote("Перший\u0007 рядок\nдругий\u0000 текст")).toBe("Перший рядок другий текст");
        expect(cleanAnchorQuote("  a\t\tb  ")).toBe("a b");
        expect(cleanAnchorQuote("\u2028x\u2029")).toBe("x");
    });

    it("stores the cleaned quote", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const dto = await svc.addComment(admin, pg.id, "x", { blockId: "blk-2", quote: "Перший\u0007 рядок\nдругий\u0000 текст" });
        expect(dto.anchor?.quote).toBe("Перший рядок другий текст");
    });

    it("accepts a quote of exactly 300 characters and refuses 301, counting characters and not UTF-16 units", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const edge = await svc.addComment(admin, pg.id, "x", { blockId: "blk-3", quote: longText(300) });
        expect(edge.anchor?.quote.length).toBe(300);
        await expect(svc.addComment(admin, pg.id, "x", { blockId: "blk-3", quote: longText(301) })).rejects.toMatchObject({ status: 400 });
        // Emoji take two UTF-16 units each: 150 of them are 300 characters and must still be accepted.
        const emoji = await svc.addComment(admin, pg.id, "x", { blockId: "blk-3", quote: "😀".repeat(300) });
        expect(Array.from(emoji.anchor?.quote ?? "").length).toBe(300);
        await expect(svc.addComment(admin, pg.id, "x", { blockId: "blk-3", quote: "😀".repeat(301) })).rejects.toMatchObject({ status: 400 });
    });

    it("refuses an empty quote, a quote of spaces or control characters only, and leaves nothing behind", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const before = (await svc.listComments(admin, pg.id)).length;
        for (const quote of ["", "   ", "\n\t", "\u0007\u0008"]) {
            await expect(svc.addComment(admin, pg.id, "x", { blockId: "blk-4", quote })).rejects.toMatchObject({ status: 400 });
        }
        expect((await svc.listComments(admin, pg.id)).length).toBe(before);
    });

    it("refuses a block id that is empty, too long or has characters outside [A-Za-z0-9_-]", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        // undefined is not a block either: only null means "no block".
        for (const blockId of ["", "bad id!", "a/b", "блок", longText(65), "x;DROP", undefined as unknown as string]) {
            await expect(svc.addComment(admin, pg.id, "x", { blockId, quote: "текст" })).rejects.toMatchObject({ status: 400 });
        }
        const ok = await svc.addComment(admin, pg.id, "x", { blockId: longText(64, "Z"), quote: "текст" });
        expect(ok.anchor?.blockId).toHaveLength(64);
    });
});

// ---- permissions ----------------------------------------------------------------

describe("permissions for anchored comments", () => {
    it("a reader with only read access cannot add an anchored comment, and nothing is stored", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const reader = await member(sp.id, "read");
        const before = (await svc.listComments(admin, pg.id)).length;
        await expect(svc.addComment(reader.actor, pg.id, "Спроба", { blockId: "blk-5", quote: "текст" })).rejects.toMatchObject({
            status: 403,
        });
        expect((await svc.listComments(admin, pg.id)).length).toBe(before);
    });

    it("a reader sees the anchors that commenters left", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const commenter = await member(sp.id, "comment");
        const reader = await member(sp.id, "read");
        await svc.addComment(commenter.actor, pg.id, "Видно всім", { blockId: "blk-6", quote: "Перший абзац" });
        const seen = await svc.listComments(reader.actor, pg.id);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.anchor).toEqual({ blockId: "blk-6", quote: "Перший абзац" });
    });
});

// ---- database work per call ------------------------------------------------------

describe("an anchor does not add database work", () => {
    it("listing a page of anchored comments takes as many queries as a page of plain ones", async () => {
        const sp = await space();
        const plainPage = await page(sp.id);
        const anchoredPage = await page(sp.id);
        for (let i = 0; i < 3; i++) {
            await svc.addComment(admin, plainPage.id, `Звичайний ${i}`);
            await svc.addComment(admin, anchoredPage.id, `З цитатою ${i}`, { blockId: `blk-${i}`, quote: "Перший абзац" });
        }
        const plain = await queriesOf(c, () => svc.listComments(admin, plainPage.id));
        const anchored = await queriesOf(c, () => svc.listComments(admin, anchoredPage.id));
        expect(anchored.value).toHaveLength(3);
        expect(anchored.queries).toBe(plain.queries);
    });

    it("adding an anchored comment takes as many queries as adding a plain one", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const plain = await queriesOf(c, () => svc.addComment(admin, pg.id, "Звичайний"));
        const anchored = await queriesOf(c, () => svc.addComment(admin, pg.id, "З цитатою", { blockId: "blk-7", quote: "текст" }));
        expect(anchored.queries).toBe(plain.queries);
    });
});

// ---- HTTP -------------------------------------------------------------------------

describe("POST /api/pages/:id/comments with an anchor", () => {
    it("creates the comment with the anchor and returns it, and the list carries it", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const created = await app.inject({
            method: "POST",
            url: `/api/pages/${pg.id}/comments`,
            headers: { cookie: adminCookie },
            payload: { body: "Тут неточність", anchor: { blockId: "blk-8", quote: "Перший абзац" } },
        });
        expect(created.statusCode).toBe(201);
        const dto = created.json() as CommentDto;
        expect(dto.anchor).toEqual({ blockId: "blk-8", quote: "Перший абзац" });

        const list = await app.inject({ method: "GET", url: `/api/pages/${pg.id}/comments`, headers: { cookie: adminCookie } });
        expect(list.statusCode).toBe(200);
        expect(list.json()).toEqual([expect.objectContaining({ id: dto.id, anchor: { blockId: "blk-8", quote: "Перший абзац" } })]);
    });

    it("creates a comment without an anchor exactly as before, with anchor null", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const created = await app.inject({
            method: "POST",
            url: `/api/pages/${pg.id}/comments`,
            headers: { cookie: adminCookie },
            payload: { body: "Без прив'язки" },
        });
        expect(created.statusCode).toBe(201);
        expect(created.json()).toMatchObject({ body: "Без прив'язки", anchor: null });
    });

    it("answers 400 for a missing quote, a bad block id, a long quote and an empty quote", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const bad = [
            { blockId: "blk-9" },
            { blockId: "bad id!", quote: "текст" },
            { blockId: "", quote: "текст" },
            { blockId: longText(65), quote: "текст" },
            { blockId: "blk-9", quote: longText(301) },
            { blockId: "blk-9", quote: "   " },
        ];
        for (const anchor of bad) {
            const res = await app.inject({
                method: "POST",
                url: `/api/pages/${pg.id}/comments`,
                headers: { cookie: adminCookie },
                payload: { body: "x", anchor },
            });
            expect(res.statusCode, JSON.stringify(anchor)).toBe(400);
        }
    });

    it("answers 403 to a reader who tries to anchor a comment over HTTP", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const reader = await member(sp.id, "read");
        const res = await app.inject({
            method: "POST",
            url: `/api/pages/${pg.id}/comments`,
            headers: { cookie: reader.cookie },
            payload: { body: "x", anchor: { blockId: "blk-10", quote: "текст" } },
        });
        expect(res.statusCode).toBe(403);
    });
});

// ---- MCP --------------------------------------------------------------------------

async function connectAgent(spaceId: string): Promise<Client> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    await svc.setGrant(admin, { resourceType: "space", resourceId: spaceId, principalType: "agent", principalId: ag.id, level: "comment" });
    const { token } = await svc.createToken(admin, ag.id, { name: "main", maxLevel: "comment", spaceIds: null, pageIds: null });
    const client = new Client({ name: "anchor-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    mcpClients.push(client);
    return client;
}

const textOf = (result: unknown): string =>
    (((result as { content?: { text?: string }[] }).content) ?? []).map((item) => item.text ?? "").join("\n");

describe("the add_comment MCP tool with a quote", () => {
    it("stores the quote without a block, and list_comments shows the quote next to the comment", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const client = await connectAgent(sp.id);
        const added = await client.callTool({
            name: "add_comment",
            arguments: { pageId: pg.id, body: "Перевірити цю фразу", quote: "Перший абзац  тексту" },
        });
        expect(added.isError).toBeFalsy();
        expect(textOf(added)).toContain("Прив'язано до цитати.");

        const stored = await svc.listComments(admin, pg.id);
        expect(stored).toHaveLength(1);
        expect(stored[0]?.anchor).toEqual({ blockId: null, quote: "Перший абзац тексту" });

        const listed = await client.callTool({ name: "list_comments", arguments: { pageId: pg.id } });
        expect(textOf(listed)).toContain("до «Перший абзац тексту»");
    });

    it("without a quote the comment has no anchor and the reply does not mention one", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const client = await connectAgent(sp.id);
        const added = await client.callTool({ name: "add_comment", arguments: { pageId: pg.id, body: "Просто коментар" } });
        expect(added.isError).toBeFalsy();
        expect(textOf(added)).not.toContain("цитати");
        expect((await svc.listComments(admin, pg.id))[0]?.anchor).toBeNull();
    });

    it("refuses a quote that cleans to nothing or runs past 300 characters", async () => {
        const sp = await space();
        const pg = await page(sp.id);
        const client = await connectAgent(sp.id);
        const blank = await client.callTool({ name: "add_comment", arguments: { pageId: pg.id, body: "x", quote: "   " } });
        const long = await client.callTool({ name: "add_comment", arguments: { pageId: pg.id, body: "x", quote: longText(301) } });
        expect(blank.isError).toBe(true);
        expect(long.isError).toBe(true);
        expect(await svc.listComments(admin, pg.id)).toHaveLength(0);
    });
});

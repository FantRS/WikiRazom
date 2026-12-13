import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, openDb, newId } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { escapeHtml, isLinkPreviewBot, LINK_PREVIEW_BOTS, plainText, previewTarget, withPreviewTags } from "../src/link-preview.js";
import { createSettingsStore, type SettingsStore } from "../src/settings/index.js";
import type { Actor } from "../src/types.js";

// Bot and browser User-Agents, and the small index.html of the SPA shell (the real one has the same head tags).
const BOT_UA = "TelegramBot (like TwitterBot)";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const INDEX_HTML = [
    "<!doctype html>",
    '<html lang="uk">',
    "    <head>",
    '        <meta charset="UTF-8" />',
    '        <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '        <meta name="description" content="WikiRazom: база знань для людей і AI-агентів" />',
    '        <link rel="icon" href="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" />',
    "        <title>WikiRazom</title>",
    "    </head>",
    "    <body>",
    '        <div id="root"></div>',
    '        <script type="module" src="/assets/index-test.js"></script>',
    "    </body>",
    "</html>",
    "",
].join("\n");

const ADMIN_EMAIL = "admin@preview.test";
const ADMIN_PASSWORD = "admin-pass-123";
/** Admin name: it must never appear in a card (authors are not shown). */
const ADMIN_NAME = "Авторка Таємна";
const SECRET_TEXT = "СЕКРЕТНИЙ-ВМІСТ-7731";
const SECRET_TAG = "секретний-тег-55";
const MISSING_ID = "00000000-0000-4000-8000-000000000000";
const SPACE_NAME = "Інструкції з доступу";
const PAGE_NAME = "Ключі доступу";
const BRAND = "WikiRazom";

let db: Db;
let app: FastifyInstance;
let store: SettingsStore;
let webDir: string;
let dataDir: string;
let admin: Extract<Actor, { type: "user" }>;
let adminCookie: string;

let spaceId: string;
let pageId: string;
let evilId: string;
let dollarId: string;
let longId: string;
let draftId: string;
let trashedId: string;
let archivedPageId: string;
let closedKey: string;
let closedPageId: string;
let hiddenPageId: string;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    const adminId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        adminId,
        ADMIN_EMAIL,
        ADMIN_NAME,
        await hashPassword(ADMIN_PASSWORD),
    ]);
    admin = { type: "user", id: adminId, name: ADMIN_NAME, email: ADMIN_EMAIL, isAdmin: true };
    webDir = mkdtempSync(join(tmpdir(), "wrz-preview-web-"));
    dataDir = mkdtempSync(join(tmpdir(), "wrz-preview-data-"));
    writeFileSync(join(webDir, "index.html"), INDEX_HTML);
    store = await createSettingsStore(db, { dataDir, env: {}, log: () => undefined });
    app = await buildApp({ db, webDist: webDir, settings: store });
    adminCookie = await loginCookie();

    spaceId = (await createSpace("instr", SPACE_NAME)).id;
    // The open space is read by every employee (the "everyone" group), as in a normal workspace.
    await grantEveryone("space", spaceId, "read");
    pageId = (await createPage(spaceId, PAGE_NAME, { contentMd: `# Ключі\n\n${SECRET_TEXT}`, tags: [SECRET_TAG] })).id;
    evilId = (await createPage(spaceId, `"><script>alert(1)</script>`)).id;
    dollarId = (await createPage(spaceId, "Ціна $& $1")).id;
    longId = (await createPage(spaceId, "Дуже довга назва сторінки ".repeat(12))).id;
    draftId = (await createPage(spaceId, "Чернетка плану", { status: "draft" })).id;
    trashedId = (await createPage(spaceId, "Видалена сторінка")).id;
    await db.query("UPDATE pages SET deleted_at = now() WHERE id = $1", [trashedId]);
    const archived = await createSpace("arch", "Архів таємний");
    archivedPageId = (await createPage(archived.id, "Архівна нотатка")).id;
    await db.query("UPDATE spaces SET archived_at = now() WHERE id = $1", [archived.id]);
    // A space nobody but admins reads: no grant for "everyone". And a page of the open space that "everyone" may not read.
    closedKey = "closed";
    const closed = await createSpace(closedKey, "Закрите ядро");
    closedPageId = (await createPage(closed.id, "Закрита сторінка")).id;
    hiddenPageId = (await createPage(spaceId, "Сторінка лише для керівників")).id;
    await grantEveryone("page", hiddenPageId, "none");
}, 120_000);

afterAll(async () => {
    await app?.close();
    store?.close();
    await db?.close();
    for (const dir of [webDir, dataDir]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Every test starts with the defaults: the setting off and no public address. */
beforeEach(async () => {
    await store.update(admin, { "seo.linkPreviewTitles": null, "general.publicUrl": null });
});

// ---- helpers -------------------------------------------------------------------

async function loginCookie(): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    if (!match) throw new Error("вхід адміна не вдався");
    return `wrz_session=${match[1]}`;
}

function asAdmin(method: "GET" | "POST", url: string, payload?: Record<string, unknown>) {
    return app.inject({ method, url, headers: { cookie: adminCookie }, payload });
}

/** A grant for the "everyone" group, written directly: the triggers of schema.sql bump the access version. */
async function grantEveryone(resourceType: "space" | "page", resourceId: string, level: "read" | "none"): Promise<void> {
    await db.query(
        "INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, $2, $3, 'group', 'everyone', $4)",
        [newId(), resourceType, resourceId, level],
    );
}

async function createSpace(key: string, name: string): Promise<{ id: string }> {
    const res = await asAdmin("POST", "/api/spaces", { key, name });
    expect(res.statusCode).toBe(201);
    return { id: res.json().id as string };
}

async function createPage(space: string, title: string, extra: Record<string, unknown> = {}): Promise<{ id: string }> {
    const res = await asAdmin("POST", "/api/pages", { spaceId: space, title, contentMd: "Текст.", ...extra });
    expect(res.statusCode).toBe(201);
    return { id: res.json().id as string };
}

const botGet = (url: string, userAgent = BOT_UA) => app.inject({ method: "GET", url, headers: { "user-agent": userAgent } });

/** Content of one meta tag of the card, or undefined when the tag is absent. */
function meta(html: string, key: string): string | undefined {
    return new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(html)?.[1];
}

async function enable(values: Record<string, unknown>): Promise<void> {
    await store.update(admin, values);
}

// ---- detection and targets -----------------------------------------------------

describe("bot detection and targets", () => {
    it("keeps the list of known link preview bots", () => {
        expect(LINK_PREVIEW_BOTS).toHaveLength(17);
        expect(LINK_PREVIEW_BOTS).toEqual(
            expect.arrayContaining([
                "TelegramBot",
                "Slackbot",
                "Slack-ImgProxy",
                "facebookexternalhit",
                "Facebot",
                "Twitterbot",
                "WhatsApp",
                "LinkedInBot",
                "Discordbot",
                "Viber",
                "SkypeUriPreview",
                "vkShare",
                "Googlebot",
                "bingbot",
                "Applebot",
                "Embedly",
                "Mastodon",
            ]),
        );
    });

    it("recognises every listed bot in any letter case, and no browser", () => {
        for (const bot of LINK_PREVIEW_BOTS) {
            expect(isLinkPreviewBot(`Mozilla/5.0 (compatible; ${bot}/1.0)`), bot).toBe(true);
            expect(isLinkPreviewBot(bot.toUpperCase()), bot).toBe(true);
        }
        expect(isLinkPreviewBot(BROWSER_UA)).toBe(false);
        expect(isLinkPreviewBot("")).toBe(false);
        expect(isLinkPreviewBot(undefined)).toBe(false);
    });

    it("maps the wiki paths to targets and leaves the rest alone", () => {
        expect(previewTarget("/")).toEqual({ kind: "home" });
        expect(previewTarget("/p/abc")).toEqual({ kind: "page", id: "abc" });
        expect(previewTarget("/p/abc/edit")).toEqual({ kind: "page", id: "abc" });
        expect(previewTarget("/s/instr")).toEqual({ kind: "space", key: "instr" });
        for (const path of ["/p", "/api/pages/abc", "/api/health", "/mcp", "/assets/index-test.js", "/studio/", "/proposals/x"]) {
            expect(previewTarget(path), path).toBeUndefined();
        }
    });
});

// ---- escaping, length and injection --------------------------------------------

describe("escaping, length and injection", () => {
    it("escapes markup in attribute text", () => {
        expect(escapeHtml(`"><script>alert(1)</script>&'`)).toBe("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;");
    });

    it("flattens control characters and caps the length in characters", () => {
        expect(plainText("а\n\tб\u0000в")).toBe("а б в");
        const capped = plainText("я".repeat(300));
        expect([...capped]).toHaveLength(120);
        expect(capped.endsWith("…")).toBe(true);
    });

    it("inserts the tags as text, so a $& in a name stays literal", () => {
        const out = withPreviewTags("<head>\n</head>", ["<title>A $& B $1</title>"]);
        expect(out).toContain("<title>A $& B $1</title>");
    });

    it("replaces the old title and description and keeps the rest of the shell", () => {
        const out = withPreviewTags(INDEX_HTML, ["<title>Новий</title>"]);
        expect(out.split("<title").length - 1).toBe(1);
        expect(out).not.toContain('name="description" content="WikiRazom: база знань');
        expect(out).toContain('<div id="root"></div>');
        expect(out).toContain('<script type="module" src="/assets/index-test.js"></script>');
    });
});

// ---- the endpoints -------------------------------------------------------------

describe("browsers get index.html unchanged", () => {
    it("(a) a browser on a page link gets the same file as before", async () => {
        const res = await app.inject({ method: "GET", url: `/p/${pageId}`, headers: { "user-agent": BROWSER_UA } });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
        expect(res.body).toBe(INDEX_HTML);
    });

    it("a browser on the home and space links gets the same file too", async () => {
        for (const url of ["/", `/s/instr`]) {
            const res = await app.inject({ method: "GET", url, headers: { "user-agent": BROWSER_UA } });
            expect(res.statusCode, url).toBe(200);
            expect(res.body, url).toBe(INDEX_HTML);
        }
    });
});

describe("bots get the brand card", () => {
    it("(b) without the setting every link shows the brand and no page or space name", async () => {
        for (const url of [`/p/${pageId}`, "/s/instr", "/"]) {
            const res = await botGet(url);
            expect(res.statusCode, url).toBe(200);
            expect(res.headers["content-type"], url).toBe("text/html; charset=utf-8");
            expect(res.body, url).toContain(`<title>${BRAND}</title>`);
            expect(meta(res.body, "og:title"), url).toBe(BRAND);
            expect(meta(res.body, "og:site_name"), url).toBe(BRAND);
            expect(meta(res.body, "og:type"), url).toBe("website");
            expect(meta(res.body, "og:locale"), url).toBe("uk_UA");
            expect(meta(res.body, "twitter:card"), url).toBe("summary_large_image");
            expect(meta(res.body, "description"), url).toBe("База знань для людей і AI-агентів");
            expect(res.body, url).not.toContain(PAGE_NAME);
            expect(res.body, url).not.toContain(SPACE_NAME);
            expect(res.body, url).not.toContain(SECRET_TEXT);
            expect(res.body, url).toContain('<div id="root"></div>');
        }
    });

    it("(b) with no public address there is no og:image and no og:url", async () => {
        const res = await botGet(`/p/${pageId}`);
        expect(res.body).not.toContain("og:image");
        expect(res.body).not.toContain("og:url");
        expect(res.body).not.toContain("twitter:image");
    });

    it("(c) with the setting on, a page link shows the page and space names, never the content", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        const res = await botGet(`/p/${pageId}`);
        expect(res.statusCode).toBe(200);
        expect(meta(res.body, "og:title")).toBe(`${PAGE_NAME} — ${SPACE_NAME}`);
        expect(meta(res.body, "twitter:title")).toBe(`${PAGE_NAME} — ${SPACE_NAME}`);
        expect(meta(res.body, "og:site_name")).toBe(BRAND);
        expect(res.body).not.toContain(SECRET_TEXT);
        expect(res.body).not.toContain(SECRET_TAG);
        expect(res.body).not.toContain(ADMIN_NAME);
    });

    it("(c) with the setting on, a space link shows the space name only", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        const res = await botGet("/s/instr");
        expect(meta(res.body, "og:title")).toBe(SPACE_NAME);
        expect(res.body).not.toContain(PAGE_NAME);
        expect(res.body).not.toContain(SECRET_TEXT);
    });

    it("(c) a space or a page that not every employee can read shows only the brand, with the setting on", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        for (const url of [`/s/${closedKey}`, `/p/${closedPageId}`, `/p/${hiddenPageId}`]) {
            const res = await botGet(url);
            expect(res.statusCode, url).toBe(200);
            expect(meta(res.body, "og:title"), url).toBe(BRAND);
            for (const secret of ["Закрите ядро", "Закрита сторінка", "Сторінка лише для керівників"]) expect(res.body, url).not.toContain(secret);
        }
    });

    it("(c) a space key is matched without regard to case, as the interface does", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        expect(meta((await botGet("/s/INSTR")).body, "og:title")).toBe(SPACE_NAME);
        expect(meta((await botGet("/s/Instr")).body, "og:title")).toBe(SPACE_NAME);
    });

    it("(d) names with markup are escaped, and a $& in a name stays text", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        const evil = await botGet(`/p/${evilId}`);
        expect(evil.body).not.toContain("<script>alert(1)");
        expect(meta(evil.body, "og:title")).toBe(`&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; — ${SPACE_NAME}`);
        const dollar = await botGet(`/p/${dollarId}`);
        // The ampersand is escaped in the attribute; "$&" was not expanded into the matched markup.
        expect(meta(dollar.body, "og:title")).toBe(`Ціна $&amp; $1 — ${SPACE_NAME}`);
    });

    it("(d) a long name is cut to 120 characters", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        const res = await botGet(`/p/${longId}`);
        const title = meta(res.body, "og:title") ?? "";
        expect([...title]).toHaveLength(120);
        expect(title.endsWith("…")).toBe(true);
        expect(res.body).toContain(`<title>${title}</title>`);
    });

    it("(e) with a public address the absolute image and url are set, with no double slash", async () => {
        await enable({ "general.publicUrl": "https://wiki.example.com/" });
        const res = await botGet(`/p/${pageId}`);
        expect(meta(res.body, "og:url")).toBe(`https://wiki.example.com/p/${pageId}`);
        expect(meta(res.body, "og:image")).toBe("https://wiki.example.com/og-card.png");
        expect(meta(res.body, "og:image:width")).toBe("1200");
        expect(meta(res.body, "og:image:height")).toBe("630");
        expect(meta(res.body, "twitter:image")).toBe("https://wiki.example.com/og-card.png");
        const home = await botGet("/");
        expect(meta(home.body, "og:url")).toBe("https://wiki.example.com/");
    });

    it("(f) an unknown id answers with the brand card, not an error", async () => {
        await enable({ "seo.linkPreviewTitles": true });
        for (const url of [`/p/${MISSING_ID}`, "/s/nope", `/p/${draftId}`, `/p/${trashedId}`, `/p/${archivedPageId}`, "/s/arch"]) {
            const res = await botGet(url);
            expect(res.statusCode, url).toBe(200);
            expect(meta(res.body, "og:title"), url).toBe(BRAND);
            expect(res.body, url).not.toContain("Чернетка плану");
            expect(res.body, url).not.toContain("Видалена сторінка");
            expect(res.body, url).not.toContain("Архівна нотатка");
            expect(res.body, url).not.toContain("Архів таємний");
        }
    });

    it("(g) API paths are not touched for a bot", async () => {
        const health = await botGet("/api/health");
        expect(health.statusCode).toBe(200);
        expect(health.json()).toEqual({ ok: true });
        const pages = await botGet(`/api/pages/${pageId}`);
        expect(pages.statusCode).toBe(401);
        expect(pages.headers["content-type"]).toContain("application/json");
        expect(pages.body).not.toContain("<meta");
    });

    it("(h) a new build of index.html is served without a restart", async () => {
        const file = join(webDir, "index.html");
        try {
            writeFileSync(file, INDEX_HTML.replace("</head>", '    <meta name="build" content="v2" />\n    </head>'));
            const future = new Date(Date.now() + 60_000);
            utimesSync(file, future, future);
            const res = await botGet(`/p/${pageId}`);
            expect(res.body).toContain('name="build" content="v2"');
        } finally {
            writeFileSync(file, INDEX_HTML);
        }
        const back = await botGet(`/p/${pageId}`);
        expect(back.body).not.toContain('name="build" content="v2"');
    });
});

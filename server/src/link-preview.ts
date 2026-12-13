import { readFile, stat } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "./db.js";
import { pageChainLevels, spaceLevel } from "./permissions.js";
import type { SettingsStore } from "./settings/index.js";
import { type Actor, atLeast } from "./types.js";

/**
 * Link cards for bots (Telegram, Slack, Facebook, Discord...). A bot fetches a link without a login, so by default every
 * link gets the same brand card. A page or space name is added only when seo.linkPreviewTitles is on, and only for what
 * every employee can see without a grant of their own (the "everyone" group). Content, excerpts, authors and tags never
 * leave the server. Browsers do not reach this code: they get index.html as before.
 */

/** User-Agent fragments of the link preview bots, matched case-insensitively. */
export const LINK_PREVIEW_BOTS: readonly string[] = [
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
];

const BOT_TOKENS: readonly string[] = LINK_PREVIEW_BOTS.map((bot) => bot.toLowerCase());

export function isLinkPreviewBot(userAgent: string | undefined): boolean {
    if (!userAgent) return false;
    const agent = userAgent.toLowerCase();
    return BOT_TOKENS.some((token) => agent.includes(token));
}

/** What a link points at: the wiki home, a page (/p/<id>) or a space (/s/<key>). */
export type PreviewTarget = { kind: "home" } | { kind: "page"; id: string } | { kind: "space"; key: string };

/** Target of a path without its query string. Undefined for everything else (API, assets, unknown paths). */
export function previewTarget(path: string): PreviewTarget | undefined {
    if (path === "/") return { kind: "home" };
    // Only the first segment after /p/ or /s/ names the page or space; anything after it is ignored.
    const match = /^\/(p|s)\/([^/]*)/.exec(path);
    if (!match) return undefined;
    return match[1] === "p" ? { kind: "page", id: match[2] } : { kind: "space", key: match[2] };
}

const DESCRIPTION = "База знань для людей і AI-агентів";
const DEFAULT_BRAND = "WikiRazom";
const LOCALE = "uk_UA";
const CARD_IMAGE_PATH = "/og-card.png";
const CARD_IMAGE_WIDTH = 1200;
const CARD_IMAGE_HEIGHT = 630;
/** Longest name in a card, in characters. Longer names are cut with an ellipsis. */
const MAX_TITLE_CHARS = 120;
/** Longest id or key looked up. Real ids are UUIDs and keys are short; a longer value is a mistake or an attack. */
const MAX_LOOKUP_LENGTH = 200;

const HTML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for a double-quoted attribute or for element text. Every value that reaches the head goes through it. */
export function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** One line of text: control characters and runs of spaces become a single space, then the length is capped. */
export function plainText(value: string, max = MAX_TITLE_CHARS): string {
    const flat = value.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim();
    // Counted in code points, so a cut never splits a surrogate pair.
    const chars = [...flat];
    return chars.length <= max ? flat : `${chars.slice(0, max - 1).join("")}…`;
}

export interface LinkPreviewCard {
    /** Shown as the card title: the brand, or the page and space names when they are allowed. */
    title: string;
    /** Brand name, shown as the site name. */
    siteName: string;
    /** Public address without a trailing slash. Undefined when general.publicUrl is empty. */
    baseUrl?: string;
    /** Path of the link as requested, without the query string. */
    path: string;
}

/** Meta tags of the card. Relative addresses are not accepted by bots, so the absolute ones are left out without baseUrl. */
export function previewMetaTags(card: LinkPreviewCard): string[] {
    const title = escapeHtml(plainText(card.title));
    const site = escapeHtml(plainText(card.siteName));
    const description = escapeHtml(DESCRIPTION);
    const tags = [
        `<title>${title}</title>`,
        `<meta name="description" content="${description}" />`,
        `<meta property="og:title" content="${title}" />`,
        `<meta property="og:description" content="${description}" />`,
        `<meta property="og:site_name" content="${site}" />`,
        `<meta property="og:type" content="website" />`,
        `<meta property="og:locale" content="${LOCALE}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
        `<meta name="twitter:title" content="${title}" />`,
        `<meta name="twitter:description" content="${description}" />`,
    ];
    if (card.baseUrl !== undefined) {
        const image = escapeHtml(`${card.baseUrl}${CARD_IMAGE_PATH}`);
        tags.push(
            `<meta property="og:url" content="${escapeHtml(`${card.baseUrl}${card.path}`)}" />`,
            `<meta property="og:image" content="${image}" />`,
            `<meta property="og:image:width" content="${CARD_IMAGE_WIDTH}" />`,
            `<meta property="og:image:height" content="${CARD_IMAGE_HEIGHT}" />`,
            `<meta name="twitter:image" content="${image}" />`,
        );
    }
    return tags;
}

/**
 * index.html with the card in its head. The old title and description tags are removed, so there is one of each.
 * The replacements are functions: a "$&" in a name must stay text, not become part of the markup.
 */
export function withPreviewTags(indexHtml: string, tags: readonly string[]): string {
    const block = tags.map((tag) => `        ${tag}\n`).join("") + "    ";
    // A removed tag takes its own indentation and line break, and nothing of the next line.
    const stripped = indexHtml
        .replace(/[ \t]*<title\b[^>]*>[\s\S]*?<\/title>[ \t]*\r?\n?/i, () => "")
        .replace(/[ \t]*<meta\s+name=["']description["'][^>]*>[ \t]*\r?\n?/i, () => "");
    return /<\/head>/i.test(stripped) ? stripped.replace(/[ \t]*<\/head>/i, () => `${block}</head>`) : `${block}${stripped}`;
}

/** index.html kept in memory. A new build (new mtime or size) is read on the next bot request, without a restart. */
export class IndexHtmlCache {
    private stamp = "";
    private html = "";

    constructor(private readonly file: string) {}

    async read(): Promise<string> {
        const info = await stat(this.file);
        const stamp = `${info.mtimeMs}:${info.size}`;
        if (stamp !== this.stamp) {
            this.html = await readFile(this.file, "utf8");
            this.stamp = stamp;
        }
        return this.html;
    }
}

interface Names {
    page?: string;
    space: string;
}

/**
 * Whom a card is for: a bot with no login, so a name is shown only if every employee sees it without a grant of their own.
 * This person has no grants and no groups except the implicit "everyone" one, and asks the permission engine the way a real
 * reader would, so a page or space that is restricted (to a group, to named people) keeps its name out of the card.
 */
const EVERYONE_VIEWER: Actor = { type: "user", id: "link-preview:everyone", name: "", email: "", isAdmin: false };

/**
 * Page and space names for a card: only these two fields, and only when the setting is on. A draft, a trashed page, a page in
 * an archived space and anything not open to every employee count as missing, as an unknown id does: the card then shows
 * the brand. Drafts are visible only to their owner in lists (discovery.ts), so their titles stay private too.
 */
async function namesFor(db: Db, target: Exclude<PreviewTarget, { kind: "home" }>): Promise<Names | undefined> {
    if (target.kind === "page") {
        if (target.id === "" || target.id.length > MAX_LOOKUP_LENGTH) return undefined;
        const row = await db.one<{ page: string; space: string }>(
            `SELECT p.title AS page, s.name AS space
             FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.id = $1 AND p.status = 'published' AND p.deleted_at IS NULL AND s.archived_at IS NULL`,
            [target.id],
        );
        if (!row) return undefined;
        const chain = await pageChainLevels(db, EVERYONE_VIEWER, target.id);
        return atLeast(chain?.levels.get(target.id) ?? "none", "read") ? { page: row.page, space: row.space } : undefined;
    }
    if (target.key === "" || target.key.length > MAX_LOOKUP_LENGTH) return undefined;
    // The key is matched without regard to case, as the interface opens a space by it (services.getSpace).
    const row = await db.one<{ id: string; space: string }>(
        "SELECT id, name AS space FROM spaces WHERE lower(key) = lower($1) AND archived_at IS NULL",
        [target.key],
    );
    if (!row) return undefined;
    return atLeast(await spaceLevel(db, EVERYONE_VIEWER, row.id), "read") ? { space: row.space } : undefined;
}

export interface LinkPreviewOptions {
    db: Db;
    settings: SettingsStore;
    /** Path of the built index.html. */
    indexHtml: string;
}

/**
 * Answers bots for the wiki home, /p/* and /s/* with index.html and the card in its head. Every other request, and every
 * request from a browser, passes on unchanged. Registered before the static plugin so that "/" is covered too.
 */
export function registerLinkPreviews(app: FastifyInstance, opts: LinkPreviewOptions): void {
    const index = new IndexHtmlCache(opts.indexHtml);
    app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
        if (req.method !== "GET" || !isLinkPreviewBot(req.headers["user-agent"])) return;
        const path = req.url.split("?")[0];
        const target = previewTarget(path);
        if (!target) return;
        // An unreadable index.html is left to the normal route, which answers as it always has.
        const html = await index.read().catch(() => undefined);
        if (html === undefined) return;

        const brand = opts.settings.get("general.workspaceName") || DEFAULT_BRAND;
        let names: Names | undefined;
        if (target.kind !== "home" && opts.settings.get("seo.linkPreviewTitles")) {
            try {
                names = await namesFor(opts.db, target);
            } catch (err) {
                // A failed read must not fail the bot: the card falls back to the brand.
                req.log.warn({ err }, "прев'ю посилання: не вдалося прочитати назву");
            }
        }
        const title = (names ? [names.page, names.space].filter(Boolean).join(" — ") : "") || brand;
        const publicUrl = opts.settings.get("general.publicUrl").replace(/\/+$/, "");
        const card: LinkPreviewCard = { title, siteName: brand, baseUrl: publicUrl === "" ? undefined : publicUrl, path };

        return reply
            .type("text/html; charset=utf-8")
            .header("Cache-Control", "no-cache")
            .header("Vary", "User-Agent")
            .send(withPreviewTags(html, previewMetaTags(card)));
    });
}

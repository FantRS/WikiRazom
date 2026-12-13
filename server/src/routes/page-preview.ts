/**
 * GET /api/pages/:id/preview: what the hover card of a link to a page shows (web/src/components/page/LinkPreviewHost.tsx).
 * The read check is the one of GET /api/pages/:id, so a page the reader cannot see, a deleted page and a missing page all
 * answer the same 404. The excerpt is plain text: no code, no chart or diagram source, no Markdown marks. The excerpt
 * depends only on the page version; the space's name and icon do not (renaming a space leaves its pages as they are), so
 * both are kept in a small LRU for one minute at most.
 */
import type { FastifyInstance } from "fastify";
import type { ActorRef, Services } from "../contract.js";
import { markdownToPlain } from "../search/text.js";
import type { Actor } from "../types.js";
import { actorOf, type RouteCtx } from "./shared.js";

/** Length of the excerpt in characters, the ellipsis included. */
export const PREVIEW_EXCERPT_CHARS = 180;
/** Entries kept per server process: one per page version that was previewed recently. */
export const PREVIEW_CACHE_MAX = 500;
/** How long an entry is served: a renamed space shows its new name within this time. */
export const PREVIEW_CACHE_TTL_MS = 60_000;

export interface PagePreviewDto {
    id: string;
    title: string;
    spaceId: string;
    spaceKey: string;
    spaceName: string;
    spaceIcon: string;
    excerpt: string;
    owner: ActorRef | null;
    updatedAt: string;
}

interface CachedParts {
    excerpt: string;
    spaceName: string;
    spaceIcon: string;
    /** When the entry was made (Date.now()). */
    at: number;
}

/** Keyed by "page id:version". A Map keeps insertion order, so the first key is the least recently used. */
const cache = new Map<string, CachedParts>();

function recall(key: string): CachedParts | undefined {
    const hit = cache.get(key);
    if (!hit) return undefined;
    cache.delete(key);
    // An old entry is dropped and made again: its excerpt is still right, but the space may have been renamed.
    if (Date.now() - hit.at >= PREVIEW_CACHE_TTL_MS) return undefined;
    cache.set(key, hit);
    return hit;
}

function remember(key: string, parts: CachedParts): void {
    cache.delete(key);
    cache.set(key, parts);
    const oldest = cache.keys().next();
    if (cache.size > PREVIEW_CACHE_MAX && !oldest.done) cache.delete(oldest.value);
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/;
const HEADING_RE = /^ {0,3}#{1,6}[ \t]+(.*)$/;

function closesFence(line: string, marker: string): boolean {
    const close = FENCE_CLOSE_RE.exec(line);
    return close !== null && close[1][0] === marker[0] && close[1].length >= marker.length;
}

/** The body without any fenced block, whatever its language. A fence that never closes runs to the end, as in CommonMark. */
function withoutFencedCode(markdown: string): string {
    if (!markdown.includes("```") && !markdown.includes("~~~")) return markdown;
    const lines = markdown.split("\n");
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        const open = FENCE_OPEN_RE.exec(lines[i]);
        if (open === null) {
            out.push(lines[i]);
            continue;
        }
        let end = i + 1;
        while (end < lines.length && !closesFence(lines[end], open[1])) end++;
        // The closing line, if there is one, is consumed with the block.
        i = end;
    }
    return out.join("\n");
}

/**
 * Inline links and images keep only their text: the address is noise in a card. The repeats are bounded, so one line of
 * hostile "[" characters costs a fixed amount of scanning per character.
 */
const LINK_RE = /!?\[([^\]\n]{0,300})\]\([^)\s]{0,500}\)/g;

const sameText = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The first non-blank line is dropped when it is a heading that repeats the title: the excerpt starts with the text. */
function withoutTitleLine(markdown: string, title: string): string {
    const wanted = sameText(title);
    if (wanted === "") return markdown;
    const lines = markdown.split("\n");
    const first = lines.findIndex((line) => line.trim() !== "");
    if (first === -1) return markdown;
    const heading = HEADING_RE.exec(lines[first]);
    if (heading === null || sameText(markdownToPlain(heading[1])) !== wanted) return markdown;
    return [...lines.slice(0, first), ...lines.slice(first + 1)].join("\n");
}

/** Cuts text to at most `max` characters, at the last word break when there is one in the second half, and adds an ellipsis. */
export function cutAtWord(text: string, max: number = PREVIEW_EXCERPT_CHARS): string {
    const chars = [...text];
    if (chars.length <= max) return text;
    const head = chars.slice(0, max - 1).join("");
    const space = head.lastIndexOf(" ");
    const cut = space > (max - 1) / 2 ? head.slice(0, space) : head;
    return `${cut.trimEnd()}…`;
}

/** Plain-text excerpt of a page for its preview card. Code, chart, diagram and formula sources are left out entirely. */
export function previewExcerpt(markdown: string, title = ""): string {
    const plain = markdownToPlain(withoutTitleLine(withoutFencedCode(markdown), title).replace(LINK_RE, "$1"));
    return cutAtWord(plain.replace(/\s+/g, " ").trim(), PREVIEW_EXCERPT_CHARS);
}

/**
 * The preview of one page for one actor. getPage runs the read check first, so nothing below it is reached for a page
 * the actor cannot read, and the cache (filled from the same version) never gives one viewer another viewer's refusal.
 */
export async function pagePreview(services: Services, actor: Actor, pageId: string): Promise<PagePreviewDto> {
    const page = await services.getPage(actor, pageId);
    const key = `${page.id}:${page.version}`;
    let parts = recall(key);
    if (parts === undefined) {
        const space = await services.getSpace(actor, page.spaceId);
        parts = { excerpt: previewExcerpt(page.contentMd, page.title), spaceName: space.name, spaceIcon: space.icon, at: Date.now() };
        remember(key, parts);
    }
    return {
        id: page.id,
        title: page.title,
        spaceId: page.spaceId,
        spaceKey: page.spaceKey,
        spaceName: parts.spaceName,
        spaceIcon: parts.spaceIcon,
        excerpt: parts.excerpt,
        owner: page.owner,
        updatedAt: page.updatedAt,
    };
}

export function registerPagePreviewRoutes(app: FastifyInstance, { services }: RouteCtx): void {
    app.get<{ Params: { id: string } }>("/api/pages/:id/preview", async (req) => pagePreview(services, actorOf(req), req.params.id));
}

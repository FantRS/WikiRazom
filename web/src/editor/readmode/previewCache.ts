/*
 * Session cache of the page previews that the hover cards show. Kept free of React so the cache rules can be tested on
 * their own. The cache belongs to the account that filled it: clearPreviewCache() runs when the signed-in user changes,
 * and an entry older than PREVIEW_TTL_MS is loaded again (other people edit pages too).
 */
import { ApiError, fetchPagePreview, type ActorRef, type PagePreviewDto } from "../../api.js";

/** How long a loaded preview is reused before the next hover loads it again. */
export const PREVIEW_TTL_MS = 60_000;

/** The most previews a session keeps. A long session with many hovers must not grow without a bound. */
export const PREVIEW_CACHE_LIMIT = 200;

export interface SpaceInfo {
    name: string;
    icon: string;
}

export interface PagePreview {
    kind: "page";
    title: string;
    excerpt: string;
    updatedAt: string;
    space: SpaceInfo;
    owner: ActorRef | null;
}

/**
 * "hidden": the reader cannot see the page, or the server has no preview endpoint, so no card opens. "error": the request
 * failed; it is not kept, and no card opens for it either.
 */
export type PreviewResult = PagePreview | { kind: "hidden" } | { kind: "error" };

interface Entry<T> {
    value: Promise<T>;
    loadedAt: number;
}

/** Bumped by every clear: a request that started before it must not fill the cache for the next session. */
let session = 0;
const pageCache = new Map<string, Entry<PreviewResult>>();

function fresh<T>(cache: Map<string, Entry<T>>, key: string): Promise<T> | null {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.loadedAt < PREVIEW_TTL_MS) return entry.value;
    cache.delete(key);
    return null;
}

function remember<T>(cache: Map<string, Entry<T>>, key: string, value: Promise<T>): void {
    // A map keeps its keys in insertion order: a key set again goes to the end, so the first key is always the oldest.
    cache.delete(key);
    cache.set(key, { value, loadedAt: Date.now() });
    while (cache.size > PREVIEW_CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
    }
}

async function fetchPreview(pageId: string): Promise<PreviewResult> {
    const started = session;
    let dto: PagePreviewDto;
    try {
        dto = await fetchPagePreview(pageId);
    } catch (error) {
        // 404 is a page the reader cannot see, and also a server that predates the endpoint: no card in both cases.
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return { kind: "hidden" };
        return { kind: "error" };
    }
    // The session ended while the request was running: its result must not be kept for the next reader.
    if (started !== session) return { kind: "error" };
    return {
        kind: "page",
        title: dto.title.trim() || "Без назви",
        excerpt: dto.excerpt,
        updatedAt: dto.updatedAt,
        space: { name: dto.spaceName, icon: dto.spaceIcon ?? "" },
        owner: dto.owner,
    };
}

/** The preview of a page: from the cache while fresh, otherwise loaded. A failed load is not kept. */
export function loadPreview(pageId: string): Promise<PreviewResult> {
    const hit = fresh(pageCache, pageId);
    if (hit) return hit;
    const request = fetchPreview(pageId);
    remember(pageCache, pageId, request);
    void request.then((result) => {
        if (result.kind === "error" && pageCache.get(pageId)?.value === request) pageCache.delete(pageId);
    });
    return request;
}

/** Forgets every cached preview. Called when the signed-in user changes; requests still in flight are not kept. */
export function clearPreviewCache(): void {
    session += 1;
    pageCache.clear();
}

/** Forgets the preview of one page, e.g. after it was saved in this tab, so the next hover shows the new title. */
export function forgetPreview(pageId: string): void {
    pageCache.delete(pageId);
}

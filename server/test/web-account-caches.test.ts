import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFavorite, loadFavorites, resetFavorites, toggleFavorite } from "../../web/src/discovery.js";
import { clearDraft, purgeUnownedDrafts, readDraft, writeDraft, type EditorDraft } from "../../web/src/editor/drafts.js";
import { clearPreviewCache, forgetPreview, loadPreview, PREVIEW_CACHE_LIMIT, PREVIEW_TTL_MS } from "../../web/src/editor/readmode/previewCache.js";

// Module-level caches of the web client: one signed-in account must never see what another account loaded in this tab.

const ORIGIN = "https://wiki.example";
type Route = (method: string, path: string) => Response | Promise<Response>;

let calls: string[];
let route: Route;
const originalFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function memoryStorage(): Storage {
    const items = new Map<string, string>();
    return {
        get length() {
            return items.size;
        },
        key: (index: number) => [...items.keys()][index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
            items.set(key, String(value));
        },
        removeItem: (key: string) => {
            items.delete(key);
        },
        clear: () => items.clear(),
    } as Storage;
}

const storage = (): Storage => (globalThis as { window?: { localStorage: Storage } }).window!.localStorage;

// The hover card reads the preview endpoint: title, excerpt and space come with it, so no other request is made.
const pageBody = (title: string) => ({
    id: "p1",
    title,
    spaceId: "s1",
    spaceKey: "S1",
    spaceName: "Простір",
    spaceIcon: "",
    excerpt: `Текст сторінки «${title}».`,
    owner: null,
    updatedAt: "2026-10-01T00:00:00.000Z",
});
const NOT_FOUND = { error: { code: "not_found", message: "Немає" } };

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

beforeEach(() => {
    calls = [];
    route = () => json(404, { error: { code: "not_found", message: "Немає" } });
    (globalThis as { window?: unknown }).window = { localStorage: memoryStorage(), dispatchEvent: () => true };
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        calls.push(`${method} ${path}`);
        return route(method, path);
    }) as unknown as typeof fetch;
    clearPreviewCache();
    resetFavorites();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
});

const callsTo = (prefix: string) => calls.filter((call) => call.includes(prefix)).length;

describe("preview cache: a session change drops the previews", () => {
    it("serves a fresh preview from the cache", async () => {
        route = (_m, path) => (path === "/api/pages/p1/preview" ? json(200, pageBody("Звіт")) : json(404, NOT_FOUND));
        await loadPreview("p1");
        const again = await loadPreview("p1");
        expect(callsTo("/api/pages/p1")).toBe(1);
        expect(again).toMatchObject({ kind: "page", title: "Звіт" });
    });

    it("loads the page again after clearPreviewCache, with the new account's view", async () => {
        let title = "Звіт A";
        route = (_m, path) => (path === "/api/pages/p1/preview" ? json(200, pageBody(title)) : json(404, NOT_FOUND));
        await loadPreview("p1");
        clearPreviewCache();
        title = "Звіт B";
        const next = await loadPreview("p1");
        expect(callsTo("/api/pages/p1")).toBe(2);
        expect(next).toMatchObject({ kind: "page", title: "Звіт B" });
    });

    it("does not keep a request that was still in flight when the session changed", async () => {
        const first = deferred<Response>();
        let title = "Звіт A";
        route = (_m, path) => {
            if (path !== "/api/pages/p1/preview") return json(404, NOT_FOUND);
            return calls.length === 1 ? first.promise : json(200, pageBody(title));
        };
        const pending = loadPreview("p1");
        clearPreviewCache();
        first.resolve(json(200, pageBody("Звіт A")));
        await pending;

        title = "Звіт B";
        const next = await loadPreview("p1");
        expect(callsTo("/api/pages/p1")).toBe(2);
        expect(next).toMatchObject({ kind: "page", title: "Звіт B" });
    });

    it("does not ask for the space of a page that was loaded before the session changed", async () => {
        const page = deferred<Response>();
        route = (_m, path) => (path === "/api/pages/p1/preview" ? page.promise : json(404, NOT_FOUND));
        const pending = loadPreview("p1");
        clearPreviewCache();
        page.resolve(json(200, pageBody("Звіт A")));
        expect(await pending).toEqual({ kind: "error" });
        expect(callsTo("/api/spaces/")).toBe(0);
    });

    it("forgets one page after it was saved, and keeps the other previews", async () => {
        route = (_m, path) => (path.startsWith("/api/pages/") ? json(200, pageBody("Звіт")) : json(404, NOT_FOUND));
        await loadPreview("p1");
        await loadPreview("p2");
        forgetPreview("p1");
        await loadPreview("p1");
        await loadPreview("p2");
        expect(callsTo("/api/pages/p1")).toBe(2);
        expect(callsTo("/api/pages/p2")).toBe(1);
    });

    it("loads a preview again once it is older than the TTL", async () => {
        let now = 1_000_000;
        vi.spyOn(Date, "now").mockImplementation(() => now);
        route = (_m, path) => (path === "/api/pages/p1/preview" ? json(200, pageBody("Звіт")) : json(404, NOT_FOUND));
        await loadPreview("p1");
        now += PREVIEW_TTL_MS - 1;
        await loadPreview("p1");
        expect(callsTo("/api/pages/p1")).toBe(1);
        now += 1;
        await loadPreview("p1");
        expect(callsTo("/api/pages/p1")).toBe(2);
    });

    it("does not keep a failed load", async () => {
        let fail = true;
        route = (_m, path) => {
            if (path !== "/api/pages/p1/preview") return json(404, NOT_FOUND);
            return fail ? json(500, { error: { code: "boom", message: "Збій" } }) : json(200, pageBody("Звіт"));
        };
        expect(await loadPreview("p1")).toEqual({ kind: "error" });
        fail = false;
        expect(await loadPreview("p1")).toMatchObject({ kind: "page", title: "Звіт" });
        expect(callsTo("/api/pages/p1")).toBe(2);
    });

    it("hands the owner and the space name to the card", async () => {
        route = (_m, path) =>
            path === "/api/pages/p1/preview" ? json(200, { ...pageBody("Звіт"), owner: { type: "user", id: "u1", name: "Анна" } }) : json(404, NOT_FOUND);
        expect(await loadPreview("p1")).toMatchObject({ kind: "page", space: { name: "Простір" }, owner: { name: "Анна" } });
    });

    it("opens no card for a page the reader cannot see, or when the server has no preview endpoint", async () => {
        route = () => json(404, NOT_FOUND);
        expect(await loadPreview("p1")).toEqual({ kind: "hidden" });
    });
});

describe("preview cache: a size limit", () => {
    it("keeps at most PREVIEW_CACHE_LIMIT previews and drops the oldest one when a new page passes the limit", async () => {
        route = (_m, path) => {
            const id = /^\/api\/pages\/([^/]+)\/preview$/.exec(path)?.[1];
            return id ? json(200, { ...pageBody(`Сторінка ${id}`), id }) : json(404, NOT_FOUND);
        };
        const loadsOf = (id: string) => calls.filter((call) => call === `GET /api/pages/${id}/preview`).length;

        for (let i = 0; i < PREVIEW_CACHE_LIMIT; i++) await loadPreview(`p${i}`);
        expect(loadsOf("p0")).toBe(1);

        // The limit is full; one more page evicts the oldest, p0, and nothing else.
        await loadPreview("newest");
        await loadPreview("p1");
        expect(loadsOf("p1")).toBe(1);
        await loadPreview("newest");
        expect(loadsOf("newest")).toBe(1);

        await loadPreview("p0");
        expect(loadsOf("p0")).toBe(2);
    });

    it("keeps the whole limit without a load when the pages are hovered again", async () => {
        route = (_m, path) => {
            const id = /^\/api\/pages\/([^/]+)\/preview$/.exec(path)?.[1];
            return id ? json(200, { ...pageBody("Звіт"), id }) : json(404, NOT_FOUND);
        };
        for (let i = 0; i < PREVIEW_CACHE_LIMIT; i++) await loadPreview(`q${i}`);
        for (let i = 0; i < PREVIEW_CACHE_LIMIT; i++) await loadPreview(`q${i}`);
        expect(calls.filter((call) => call.startsWith("GET /api/pages/q")).length).toBe(PREVIEW_CACHE_LIMIT);
    });
});

describe("favourites: a session change drops the previous account's list", () => {
    const favorite = { pageId: "p1", title: "Звіт", spaceId: "s1", spaceKey: "s", spaceName: "Простір", spaceIcon: "", updatedAt: "2026-10-01T00:00:00.000Z", updatedBy: null, version: 1, excerpt: "", starredAt: "2026-10-01T00:00:00.000Z" };

    it("does not show the previous account's favourites after a reset", async () => {
        route = (_m, path) => (path === "/api/favorites" ? json(200, [favorite]) : json(404, {}));
        await loadFavorites();
        expect(isFavorite("p1")).toBe(true);
        resetFavorites();
        expect(isFavorite("p1")).toBe(false);
    });

    it("loads the next account's own list after a reset", async () => {
        route = (_m, path) => (path === "/api/favorites" ? json(200, [favorite]) : json(404, {}));
        await loadFavorites();
        resetFavorites();
        route = (_m, path) => (path === "/api/favorites" ? json(200, []) : json(404, {}));
        await loadFavorites();
        expect(callsTo("/api/favorites")).toBe(2);
        expect(isFavorite("p1")).toBe(false);
    });

    it("ignores a list that was requested before the reset", async () => {
        const pending = deferred<Response>();
        route = (_m, path) => (path === "/api/favorites" ? pending.promise : json(404, {}));
        const loading = loadFavorites();
        resetFavorites();
        pending.resolve(json(200, [favorite]));
        await loading;
        expect(isFavorite("p1")).toBe(false);
    });

    it("does not restore the previous account's favourite when a toggle fails after the reset", async () => {
        route = (_m, path) => (path === "/api/favorites" ? json(200, [favorite]) : json(404, {}));
        await loadFavorites();
        const unstar = deferred<Response>();
        route = (method, path) => (method === "DELETE" && path === "/api/favorites/p1" ? unstar.promise : json(404, {}));
        const toggling = toggleFavorite("p1");
        expect(isFavorite("p1")).toBe(false);
        resetFavorites();
        unstar.resolve(json(500, { error: { code: "boom", message: "Збій" } }));
        await expect(toggling).rejects.toThrow();
        expect(isFavorite("p1")).toBe(false);
    });
});

describe("drafts: keyed by account", () => {
    const draft: EditorDraft = { title: "Чернетка", markdown: "Незбережений текст", savedAt: "2026-10-01T10:00:00.000Z", baseVersion: 3 };

    it("reads a draft back only for the account that wrote it", () => {
        expect(writeDraft("user-a", "page-1", draft)).toBe(true);
        expect(readDraft("user-a", "page-1")).toEqual(draft);
        expect(readDraft("user-b", "page-1")).toBeNull();
    });

    it("clearing a draft leaves the other account's draft of the same page alone", () => {
        writeDraft("user-a", "page-1", draft);
        writeDraft("user-b", "page-1", { ...draft, title: "Чужа" });
        clearDraft("user-b", "page-1");
        expect(readDraft("user-a", "page-1")).toEqual(draft);
        expect(readDraft("user-b", "page-1")).toBeNull();
    });

    it("removes drafts saved before the account was part of the key, and keeps the keyed ones", () => {
        const legacyKey = "wikirazom:editor-draft:page-1";
        storage().setItem(legacyKey, JSON.stringify(draft));
        writeDraft("user-a", "page-1", draft);
        purgeUnownedDrafts();
        expect(storage().getItem(legacyKey)).toBeNull();
        expect(readDraft("user-a", "page-1")).toEqual(draft);
    });
});

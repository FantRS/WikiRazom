// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../../web/src/components/AuthContext.js";
import { UNAUTHORIZED_EVENT, type Me } from "../../web/src/api.js";
import { isFavorite, loadFavorites } from "../../web/src/discovery.js";
import { readDraft, writeDraft, type EditorDraft } from "../../web/src/editor/drafts.js";
import { loadPreview } from "../../web/src/editor/readmode/previewCache.js";

// The signed-in account of this tab changes (logout, 401, another login) without a reload. Whatever the previous account
// loaded into the module-level caches must be gone for the next one.

const ORIGIN = "https://wiki.example";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER_A: Me = { id: "user-a", name: "Анна", email: "a@wiki.example", isAdmin: false };
const USER_B: Me = { id: "user-b", name: "Борис", email: "b@wiki.example", isAdmin: false };

/** The account the fake server currently has a session for. */
let session: Me | null;
let calls: string[];
const originalFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const favoriteOf = (pageId: string) => ({
    pageId,
    title: "Звіт",
    spaceId: "s1",
    spaceKey: "s",
    spaceName: "Простір",
    spaceIcon: "",
    updatedAt: "2026-10-01T00:00:00.000Z",
    updatedBy: null,
    version: 1,
    excerpt: "",
    starredAt: "2026-10-01T00:00:00.000Z",
});

function serve(method: string, path: string): Response {
    if (method === "GET" && path === "/api/auth/me") return session ? json(200, session) : json(401, { error: { code: "unauthorized", message: "Увійдіть" } });
    if (method === "POST" && path === "/api/auth/logout") {
        session = null;
        return new Response(null, { status: 204 });
    }
    if (!session) return json(401, { error: { code: "unauthorized", message: "Увійдіть" } });
    if (method === "GET" && path === "/api/pages/p1/preview") {
        return json(200, {
            id: "p1",
            title: `Звіт ${session.name}`,
            spaceId: "s1",
            spaceKey: "S1",
            spaceName: "Простір",
            spaceIcon: "",
            excerpt: `Текст для ${session.name}`,
            owner: null,
            updatedAt: "2026-10-01T00:00:00.000Z",
        });
    }
    if (method === "GET" && path === "/api/favorites") return json(200, session.id === "user-a" ? [favoriteOf("p1")] : []);
    return json(404, { error: { code: "not_found", message: "Немає" } });
}

const callsTo = (prefix: string) => calls.filter((call) => call.includes(prefix)).length;

let auth: ReturnType<typeof useAuth> | null = null;
function Probe() {
    auth = useAuth();
    return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function settle(): Promise<void> {
    await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
    });
}

async function mount(): Promise<void> {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(createElement(AuthProvider, null, createElement(Probe)));
    });
    for (let attempt = 0; attempt < 20 && auth?.loading !== false; attempt += 1) await settle();
}

/** Node 25 ships a partial localStorage that shadows jsdom's, so the drafts run on an in-memory Storage here. */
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

beforeEach(() => {
    session = USER_A;
    calls = [];
    Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        calls.push(`${method} ${path}`);
        return serve(method, path);
    }) as unknown as typeof fetch;
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    auth = null;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
});

const draft: EditorDraft = { title: "Чернетка", markdown: "Незбережений текст", savedAt: "2026-10-01T10:00:00.000Z", baseVersion: 1 };

/** What account A's session leaves in this tab: a hover preview, the favourites and an unsaved draft. */
async function warmCachesAsA(): Promise<void> {
    expect(auth?.me?.id).toBe("user-a");
    await expect(loadPreview("p1")).resolves.toMatchObject({ kind: "page", title: "Звіт Анна" });
    await loadFavorites();
    expect(isFavorite("p1")).toBe(true);
    writeDraft(USER_A.id, "p1", draft);
}

describe("AuthProvider: the previous account's data does not reach the next one in the same tab", () => {
    it("logout, then another account signs in: no stale preview, favourite or draft", async () => {
        await mount();
        await warmCachesAsA();

        await act(async () => {
            await auth!.logout();
        });
        expect(auth?.me).toBeNull();

        session = USER_B;
        await act(async () => {
            auth!.setMe(USER_B);
        });

        expect(isFavorite("p1")).toBe(false);
        await expect(loadPreview("p1")).resolves.toMatchObject({ kind: "page", title: "Звіт Борис" });
        expect(callsTo("/api/pages/p1")).toBe(2);
        expect(readDraft(USER_B.id, "p1")).toBeNull();
        expect(readDraft(USER_A.id, "p1")).toEqual(draft);
    });

    it("a 401 that ends the session clears the caches too", async () => {
        await mount();
        await warmCachesAsA();

        session = null;
        await act(async () => {
            window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
        });
        expect(auth?.me).toBeNull();
        expect(isFavorite("p1")).toBe(false);

        session = USER_B;
        await expect(loadPreview("p1")).resolves.toMatchObject({ kind: "page", title: "Звіт Борис" });
        expect(callsTo("/api/pages/p1")).toBe(2);
    });

    it("setting the same account again keeps the caches", async () => {
        await mount();
        await warmCachesAsA();

        await act(async () => {
            auth!.setMe({ ...USER_A, name: "Анна Нова" });
        });
        expect(isFavorite("p1")).toBe(true);
        await expect(loadPreview("p1")).resolves.toMatchObject({ kind: "page", title: "Звіт Анна" });
        expect(callsTo("/api/pages/p1")).toBe(1);
    });
});

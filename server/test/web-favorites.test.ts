// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isFavorite, loadFavorites, resetFavorites, toggleFavorite, useFavorites } from "../../web/src/discovery.js";

// The favourites store is shared by the star button, the sidebar, the home page and the search palette. Responses can
// arrive in any order, and a refused toggle must undo only its own change, not roll the whole list back to a snapshot.

const ORIGIN = "https://wiki.example";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Route = (method: string, path: string) => Response | Promise<Response>;

let route: Route;
let calls: string[];
const originalFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const empty = (status: number) => new Response(null, { status });
const refused = { error: { code: "boom", message: "Збій" } };

const favoriteOf = (pageId: string) => ({
    pageId,
    title: `Сторінка ${pageId}`,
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

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

/** Lets already-resolved responses and the code that awaits them run. */
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** Resolves to the error a rejected promise was rejected with, or null when it resolved. */
const outcomeOf = (promise: Promise<unknown>) => promise.then(() => null, (err: unknown) => err);

const callsTo = (prefix: string) => calls.filter((call) => call.includes(prefix)).length;

beforeEach(() => {
    calls = [];
    route = () => json(404, { error: { code: "not_found", message: "Немає" } });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        calls.push(`${method} ${path}`);
        return route(method, path);
    }) as unknown as typeof fetch;
    resetFavorites();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    resetFavorites();
});

describe("favourites: responses that arrive out of order", () => {
    it("a list requested earlier does not overwrite a newer one that arrives first", async () => {
        const older = deferred<Response>();
        const newer = deferred<Response>();
        const replies = [older.promise, newer.promise];
        route = (method, path) => (method === "GET" && path === "/api/favorites" ? replies.shift()! : json(404, {}));

        const first = loadFavorites(true);
        const second = loadFavorites(true);
        newer.resolve(json(200, [favoriteOf("B")]));
        await second;
        older.resolve(json(200, [favoriteOf("A")]));
        await first;

        expect(isFavorite("B")).toBe(true);
        expect(isFavorite("A")).toBe(false);
    });

    it("a list requested before a successful unstar does not bring the page back", async () => {
        const stale = deferred<Response>();
        const replies: Array<Promise<Response>> = [
            Promise.resolve(json(200, [favoriteOf("A")])),
            stale.promise,
            Promise.resolve(json(200, [])),
        ];
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return replies.shift()!;
            if (method === "DELETE" && path === "/api/favorites/A") return empty(204);
            return json(404, {});
        };

        await loadFavorites();
        const pending = loadFavorites(true); // served before the DELETE, answers after it
        await toggleFavorite("A");
        stale.resolve(json(200, [favoriteOf("A")]));
        await pending;

        expect(isFavorite("A")).toBe(false);
    });

    it("concurrent callers share one request", async () => {
        route = (method, path) => (method === "GET" && path === "/api/favorites" ? json(200, [favoriteOf("A")]) : json(404, {}));
        await Promise.all([loadFavorites(), loadFavorites()]);
        expect(callsTo("GET /api/favorites")).toBe(1);
        expect(isFavorite("A")).toBe(true);
    });
});

describe("favourites: a refused toggle undoes only its own change", () => {
    it("unstarring A is refused after B was unstarred: B stays removed", async () => {
        const server = new Set(["A", "B"]);
        const refusedA = deferred<Response>();
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return json(200, [...server].map(favoriteOf));
            if (method === "DELETE" && path === "/api/favorites/A") return refusedA.promise;
            if (method === "DELETE" && path === "/api/favorites/B") {
                server.delete("B");
                return empty(204);
            }
            return json(404, {});
        };

        await loadFavorites();
        const unstarA = outcomeOf(toggleFavorite("A"));
        await toggleFavorite("B");
        refusedA.resolve(json(500, refused));

        expect(await unstarA).toBeInstanceOf(Error);
        await flush();
        expect(isFavorite("A")).toBe(true);
        expect(isFavorite("B")).toBe(false);
    });

    it("a refused unstar puts the page back", async () => {
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return json(200, [favoriteOf("A")]);
            if (method === "DELETE" && path === "/api/favorites/A") return json(500, refused);
            return json(404, {});
        };

        await loadFavorites();
        const unstar = outcomeOf(toggleFavorite("A"));
        expect(isFavorite("A")).toBe(false);
        expect(await unstar).toBeInstanceOf(Error);
        await flush();
        expect(isFavorite("A")).toBe(true);
    });

    it("a refused star keeps the favourites that other toggles saved meanwhile", async () => {
        // A is saved and its reload is held. B is clicked before that reload lands, and refused after it lands.
        const reloadAfterA = deferred<Response>();
        const refusedB = deferred<Response>();
        const reloads: Array<Promise<Response>> = [reloadAfterA.promise, Promise.resolve(json(200, [favoriteOf("A")]))];
        route = (method, path) => {
            if (method === "PUT" && path === "/api/favorites/A") return empty(204);
            if (method === "PUT" && path === "/api/favorites/B") return refusedB.promise;
            if (method === "GET" && path === "/api/favorites") return reloads.shift()!;
            return json(404, {});
        };

        const starA = toggleFavorite("A");
        await flush();
        const starB = outcomeOf(toggleFavorite("B"));
        reloadAfterA.resolve(json(200, [favoriteOf("A")]));
        await starA;
        refusedB.resolve(json(404, { error: { code: "not_found", message: "Немає" } }));

        expect(await starB).toBeInstanceOf(Error);
        await flush();
        expect(isFavorite("A")).toBe(true);
    });
});

describe("favourites: a refused toggle after the first load settled", () => {
    let root: Root | null = null;
    let container: HTMLDivElement | null = null;
    let snapshot: ReturnType<typeof useFavorites> | null = null;

    function Probe() {
        snapshot = useFavorites();
        return null;
    }

    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        container?.remove();
        root = null;
        container = null;
        snapshot = null;
    });

    it("keeps the list loaded when the star was clicked before the first load finished", async () => {
        const initial = deferred<Response>();
        const refusedStar = deferred<Response>();
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return callsTo("GET /api/favorites") === 1 ? initial.promise : json(200, []);
            if (method === "PUT" && path === "/api/favorites/A") return refusedStar.promise;
            return json(404, {});
        };

        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        await act(async () => {
            root!.render(createElement(Probe));
        });

        // The mount started the first load, which is still pending when the star is clicked.
        const starring = outcomeOf(toggleFavorite("A"));
        await act(async () => {
            initial.resolve(json(200, []));
            await flush();
        });
        expect(snapshot?.loaded).toBe(true);

        await act(async () => {
            refusedStar.resolve(json(500, refused));
            await flush();
        });
        expect(await starring).toBeInstanceOf(Error);
        expect(snapshot?.loaded).toBe(true);
        expect(snapshot?.error).toBeNull();
    });
});

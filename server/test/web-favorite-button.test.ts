// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FavoriteButton } from "../../web/src/components/FavoriteButton.js";
import { resetFavorites } from "../../web/src/discovery.js";

// The star button is a toggle. Its accessible name is fixed ("Обране") and its state is aria-pressed, so a screen reader
// never hears an action label together with a pressed state. While a save is in flight the button stays enabled, so it
// keeps keyboard focus, and presses during the save do not send a second request.

const ORIGIN = "https://wiki.example";
const PAGE = "A";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Route = (method: string, path: string) => Response | Promise<Response>;

let route: Route;
let calls: string[];
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const empty = (status: number) => new Response(null, { status });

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

/** Lets resolved responses and the code awaiting them run, including the list reload that follows a toggle. */
const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

const callsTo = (prefix: string) => calls.filter((call) => call.includes(prefix)).length;

function starButton(): HTMLButtonElement {
    const button = container?.querySelector("button");
    if (!button) throw new Error("the star button is not rendered");
    return button;
}

/** Mounts the star for page A and waits for the initial favourites load. */
async function renderStar() {
    await act(async () => {
        root!.render(createElement(MantineProvider, null, createElement(FavoriteButton, { pageId: PAGE })));
        await settle();
    });
}

async function press() {
    await act(async () => {
        starButton().click();
        await settle();
    });
}

// jsdom has no matchMedia; MantineProvider reads the system colour scheme through it. The stub reports light, no preference.
let installedMatchMedia = false;
function installMatchMedia() {
    if (typeof window.matchMedia === "function") return;
    installedMatchMedia = true;
    Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: (query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => undefined,
            removeListener: () => undefined,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            dispatchEvent: () => false,
        }),
    });
}

beforeEach(() => {
    calls = [];
    installMatchMedia();
    route = () => json(404, { error: { code: "not_found", message: "Немає" } });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        calls.push(`${method} ${path}`);
        return route(method, path);
    }) as unknown as typeof fetch;
    resetFavorites();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    globalThis.fetch = originalFetch;
    if (installedMatchMedia) {
        delete (window as { matchMedia?: unknown }).matchMedia;
        installedMatchMedia = false;
    }
    resetFavorites();
});

describe("FavoriteButton: accessible name and state", () => {
    it("keeps the same accessible name when the page is starred and unstarred, and reports the state with aria-pressed", async () => {
        let starred = false;
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return json(200, starred ? [favoriteOf(PAGE)] : []);
            if (method === "PUT" && path === `/api/favorites/${PAGE}`) {
                starred = true;
                return empty(204);
            }
            if (method === "DELETE" && path === `/api/favorites/${PAGE}`) {
                starred = false;
                return empty(204);
            }
            return json(404, {});
        };

        await renderStar();
        expect(starButton().getAttribute("aria-label")).toBe("Обране");
        expect(starButton().getAttribute("aria-pressed")).toBe("false");

        await press();
        expect(calls).toContain(`PUT /api/favorites/${PAGE}`);
        expect(starButton().getAttribute("aria-label")).toBe("Обране");
        expect(starButton().getAttribute("aria-pressed")).toBe("true");

        await press();
        expect(calls).toContain(`DELETE /api/favorites/${PAGE}`);
        expect(starButton().getAttribute("aria-label")).toBe("Обране");
        expect(starButton().getAttribute("aria-pressed")).toBe("false");
    });
});

describe("FavoriteButton: while a save is in flight", () => {
    it("stays enabled and keeps focus, so keyboard users do not lose their place", async () => {
        const save = deferred<Response>();
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return json(200, []);
            if (method === "PUT" && path === `/api/favorites/${PAGE}`) return save.promise;
            return json(404, {});
        };

        await renderStar();
        starButton().focus();
        await press();

        expect(calls).toContain(`PUT /api/favorites/${PAGE}`);
        expect(starButton().disabled).toBe(false);
        expect(document.activeElement).toBe(starButton());

        await act(async () => {
            save.resolve(empty(204));
            await settle();
        });
    });

    it("ignores a second press until the first save ends, then accepts presses again", async () => {
        let starred = false;
        const save = deferred<Response>();
        route = (method, path) => {
            if (method === "GET" && path === "/api/favorites") return json(200, starred ? [favoriteOf(PAGE)] : []);
            if (method === "PUT" && path === `/api/favorites/${PAGE}`) return save.promise;
            if (method === "DELETE" && path === `/api/favorites/${PAGE}`) return empty(204);
            return json(404, {});
        };

        await renderStar();
        await press(); // PUT pending
        await press(); // must be ignored: no second request for the same page while the first is in flight
        expect(callsTo(`PUT /api/favorites/${PAGE}`)).toBe(1);
        expect(callsTo(`DELETE /api/favorites/${PAGE}`)).toBe(0);

        starred = true;
        await act(async () => {
            save.resolve(empty(204));
            await settle();
        });
        expect(starButton().getAttribute("aria-pressed")).toBe("true");

        starred = false;
        await press(); // the guard is released once the save ended, so this unstar goes through
        expect(callsTo(`DELETE /api/favorites/${PAGE}`)).toBe(1);
        expect(starButton().getAttribute("aria-pressed")).toBe("false");
    });
});

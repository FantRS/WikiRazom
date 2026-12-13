// @vitest-environment jsdom
/**
 * The stale list ("Актуалізація"): two "Перевірено" presses in a row, before the first answer comes back. Each press takes
 * its own page out of the list; a page that was already verified must not come back when the second answer lands.
 */
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SpaceProvider } from "../../web/src/components/SpaceContext.js";
import { StalePage } from "../../web/src/pages/StalePage.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalFetch = globalThis.fetch;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
/** The verify requests that have not been answered yet, oldest first. */
let verifying: Array<{ id: string; answer: () => void }> = [];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const page = (id: string) => ({
    id,
    spaceId: "s1",
    spaceKey: "OPS",
    title: `Сторінка ${id}`,
    version: 3,
    level: "admin",
    owner: { type: "user", id: "u1", name: "Ірина" },
    reviewDueAt: "2026-01-01T00:00:00.000Z",
    reviewIntervalDays: 30,
    lastVerifiedAt: null,
    openProposals: 0,
    updatedAt: "2026-02-01T00:00:00.000Z",
});

let stale = [page("a"), page("b"), page("c")];

const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

// jsdom has no matchMedia or ResizeObserver; Mantine looks for them when it mounts.
if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }) as MediaQueryList;
}
if (!("ResizeObserver" in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}
if (!("fonts" in document)) {
    Object.defineProperty(document, "fonts", { configurable: true, value: { addEventListener: () => {}, removeEventListener: () => {} } });
}

beforeEach(async () => {
    stale = [page("a"), page("b"), page("c")];
    verifying = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, "https://wiki.example").pathname;
        if (method === "GET" && path === "/api/spaces") return json(200, []);
        if (method === "GET" && path === "/api/stale") return json(200, stale);
        const verify = /^\/api\/pages\/([^/]+)\/verify$/.exec(path);
        if (method === "POST" && verify) {
            const id = verify[1];
            // The server takes the page out of the stale list when it answers; the test answers later, on purpose.
            return new Promise<Response>((resolve) =>
                verifying.push({
                    id,
                    answer: () => {
                        stale = stale.filter((row) => row.id !== id);
                        resolve(json(200, { ...page(id), version: 4, lastVerifiedAt: "2026-03-01T00:00:00.000Z" }));
                    },
                }),
            );
        }
        return json(404, { error: { code: "not_found", message: "Немає" } });
    }) as unknown as typeof fetch;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                null,
                createElement(MantineProvider, null, createElement(SpaceProvider, null, createElement(StalePage))),
            ),
        );
        await settle();
    });
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    globalThis.fetch = originalFetch;
});

const verifyButton = (title: string): HTMLButtonElement => {
    const row = [...container!.querySelectorAll<HTMLElement>(".list-row")].find((item) => item.textContent?.includes(title));
    const button = [...(row?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((item) => item.textContent?.includes("Перевірено"));
    if (!button) throw new Error(`no verify button for ${title}`);
    return button;
};

const listedTitles = () => [...container!.querySelectorAll(".list-row-title")].map((link) => link.textContent);

describe("StalePage: verifying two pages in a row", () => {
    it("keeps the list right when the second answer lands after the first", async () => {
        expect(listedTitles()).toEqual(["Сторінка a", "Сторінка b", "Сторінка c"]);

        // Both presses go out before either answer comes back.
        await act(async () => verifyButton("Сторінка a").click());
        await act(async () => verifyButton("Сторінка b").click());
        expect(verifying.map((request) => request.id)).toEqual(["a", "b"]);

        await act(async () => {
            verifying[0].answer();
            await settle();
        });
        await act(async () => {
            verifying[1].answer();
            await settle();
        });

        expect(listedTitles()).toEqual(["Сторінка c"]);
    });
});

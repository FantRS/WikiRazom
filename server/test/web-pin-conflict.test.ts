// @vitest-environment jsdom
/**
 * Pinning pages to a space showcase while another admin pins too. The picker sends the list it started from; when the
 * server refuses (409) the picker takes the fresh space, keeps the person's marks and stays open, instead of silently
 * overwriting the other admin's pin or just reporting an error.
 */
import { MantineProvider } from "@mantine/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SpaceDto, TreeNode } from "../../web/src/api.js";
import { PinnedPagesModal } from "../../web/src/components/space/PinnedPagesModal.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGIN = "https://wiki.example";
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let patches: Record<string, unknown>[];
let saved: SpaceDto[];
let closed: number;
let respond: "ok" | "conflict";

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

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

function space(pins: string[]): SpaceDto {
    return { id: "s1", key: "S", name: "Простір", description: "", icon: "", cover: "", level: "admin", pageCount: 3, pinnedPageIds: pins, owners: [] } as SpaceDto;
}

function node(id: string, title: string): TreeNode {
    return { id, parentId: null, title, icon: "", status: "published", position: 0, level: "admin", stale: false, verifiedAt: null, reviewIntervalDays: null } as TreeNode;
}

const PAGES = [node("a", "Перша"), node("b", "Друга"), node("c", "Третя")];

beforeEach(async () => {
    patches = [];
    saved = [];
    closed = 0;
    respond = "ok";
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const path = new URL(input, ORIGIN).pathname;
        if (method === "PATCH" && path === "/api/spaces/s1") {
            patches.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return respond === "conflict"
                ? json(409, { error: { code: "conflict", message: "Закріплені сторінки вже змінили" } })
                : json(200, space(["a", "b"]));
        }
        if (method === "GET" && path === "/api/spaces/s1") return json(200, space(["a", "c"]));
        return json(404, { error: { code: "not_found", message: "Немає" } });
    }) as unknown as typeof fetch;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(
            createElement(
                MantineProvider,
                null,
                createElement(PinnedPagesModal, {
                    opened: true,
                    onClose: () => {
                        closed += 1;
                    },
                    space: space(["a"]),
                    pages: PAGES,
                    onSaved: (next: SpaceDto) => {
                        saved.push(next);
                    },
                }),
            ),
        );
        await settle();
    });
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    document.body.innerHTML = "";
    root = null;
    container = null;
    globalThis.fetch = originalFetch;
});

/** Marks the page "Друга" and presses "Зберегти". */
async function markSecondAndSave() {
    // Mantine puts the label next to the input, tied by `for`.
    const label = [...document.body.querySelectorAll<HTMLLabelElement>("label")].find((element) => element.textContent?.includes("Друга"));
    const second = label ? document.getElementById(label.htmlFor) : null;
    if (!(second instanceof HTMLInputElement)) throw new Error("немає прапорця «Друга»");
    await act(async () => {
        second.click();
        await settle();
    });
    const save = [...document.body.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Зберегти");
    if (!save) throw new Error("немає кнопки «Зберегти»");
    await act(async () => {
        save.click();
        await settle();
    });
}

describe("pin picker and a concurrent pin", () => {
    it("sends the list it started from with the new one", async () => {
        await markSecondAndSave();
        expect(patches).toEqual([{ pinnedPageIds: ["a", "b"], expectedPinnedPageIds: ["a"] }]);
        expect(saved.map((s) => s.pinnedPageIds)).toEqual([["a", "b"]]);
        expect(closed).toBe(1);
    });

    it("on a 409 takes the fresh space and stays open, so the person can look and save again", async () => {
        respond = "conflict";
        await markSecondAndSave();
        expect(patches).toHaveLength(1);
        expect(saved.map((s) => s.pinnedPageIds)).toEqual([["a", "c"]]);
        expect(closed).toBe(0);
    });
});

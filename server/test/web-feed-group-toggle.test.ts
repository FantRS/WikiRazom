// @vitest-environment jsdom
/**
 * A feed group ("N changes by one author in one space") is a button that expands its pages. A button may hold phrasing
 * content only, so the row must not contain any div, and the button must still announce and toggle its list.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FeedGroupRow } from "../../web/src/components/home/FeedItem.js";
import type { FeedEntry } from "../../web/src/components/home/groupFeed.js";
import type { DiscoveryItem } from "../../web/src/discovery.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

const item = (pageId: string, title: string): DiscoveryItem => ({
    pageId,
    title,
    spaceId: "s1",
    spaceKey: "instr",
    spaceName: "Інструкції",
    spaceIcon: "book",
    updatedAt: new Date().toISOString(),
    updatedBy: { id: "u1", name: "Дмитро", type: "user" },
    version: 1,
    excerpt: "",
});

const group: Extract<FeedEntry, { kind: "group" }> = {
    kind: "group",
    key: "group-p1",
    actor: { id: "u1", name: "Дмитро", type: "user" },
    spaceName: "Інструкції",
    items: [item("p1", "Перша"), item("p2", "Друга")],
};

async function render() {
    await act(async () =>
        root.render(
            createElement(
                MantineProvider,
                { env: "test" },
                createElement(MemoryRouter, null, createElement(FeedGroupRow, { entry: group })),
            ),
        ),
    );
}

describe("feed group row", () => {
    it("holds no div inside its button", async () => {
        await render();
        const button = container.querySelector("button");
        expect(button).not.toBeNull();
        expect(button!.querySelectorAll("div")).toHaveLength(0);
    });

    it("keeps the title and the count in the button's text", async () => {
        await render();
        const button = container.querySelector("button")!;
        expect(button.textContent).toContain("Дмитро оновив 2 сторінки в «Інструкції»");
    });

    it("expands and collapses its pages with aria-expanded", async () => {
        await render();
        const button = container.querySelector<HTMLButtonElement>("button")!;
        const sublist = container.querySelector<HTMLElement>("ul.home-feed-sublist")!;
        expect(button.getAttribute("aria-expanded")).toBe("false");
        expect(sublist.hidden).toBe(true);

        await act(async () => button.click());
        expect(button.getAttribute("aria-expanded")).toBe("true");
        expect(sublist.hidden).toBe(false);
        expect(sublist.querySelectorAll("a")).toHaveLength(2);
    });
});

// @vitest-environment jsdom
/**
 * The space description clips to three lines and offers "Показати більше" only when the text is cut. The clip is measured
 * again when the description's box changes size, not only on a window resize.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SpaceDto } from "../../web/src/api.js";
import { SpaceHero } from "../../web/src/components/space/SpaceHero.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

// A fake observer that keeps its callbacks, so the test can say when the box changed size.
const observers: { callback: () => void; target: Element | null; disconnected: boolean }[] = [];
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    private entry: { callback: () => void; target: Element | null; disconnected: boolean };
    constructor(callback: () => void) {
        this.entry = { callback, target: null, disconnected: false };
        observers.push(this.entry);
    }
    observe(target: Element) {
        this.entry.target = target;
    }
    unobserve() {}
    disconnect() {
        this.entry.disconnected = true;
    }
};
// The fake layout: the description is clipped while `clipped` is set (scrollHeight beyond clientHeight).
let clipped = false;
const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight");
const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    clipped = false;
    observers.length = 0;
    Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 60 });
    Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => (clipped ? 120 : 60) });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (clientHeight) Object.defineProperty(Element.prototype, "clientHeight", clientHeight);
    if (scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", scrollHeight);
});

const space = (description: string): SpaceDto =>
    ({ id: "s1", key: "INSTR", name: "Інструкції", description, icon: "book", cover: "", level: "admin", pageCount: 2, owners: [] }) as unknown as SpaceDto;

async function render(description: string): Promise<void> {
    await act(async () =>
        root.render(
            createElement(
                MantineProvider,
                { env: "test" },
                createElement(MemoryRouter, null, createElement(SpaceHero, { space: space(description), tools: [] })),
            ),
        ),
    );
}

const moreButton = () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Показати більше");

describe("space description clip", () => {
    it("offers the toggle only once the text is clipped", async () => {
        clipped = true;
        await render("Довгий опис простору");
        expect(moreButton()).toBeDefined();
    });

    it("re-measures when the description's own box changes size, not only on a window resize", async () => {
        await render("Опис простору");
        expect(moreButton()).toBeUndefined();

        // The text now wraps into more lines: its box changes, the window does not.
        clipped = true;
        await act(async () => {
            window.dispatchEvent(new Event("resize"));
        });
        expect(moreButton()).toBeUndefined();

        const observed = observers.find((entry) => entry.target?.classList.contains("space-hero-description"));
        expect(observed).toBeDefined();
        await act(async () => observed!.callback());
        expect(moreButton()).toBeDefined();
    });

    it("stops observing when the description unmounts", async () => {
        await render("Опис простору");
        const observed = observers.find((entry) => entry.target?.classList.contains("space-hero-description"));
        expect(observed?.disconnected).toBe(false);
        await act(async () => root.unmount());
        expect(observed?.disconnected).toBe(true);
        root = createRoot(container);
    });
});

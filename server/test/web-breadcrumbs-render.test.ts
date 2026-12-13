// @vitest-environment jsdom
/**
 * The breadcrumbs while the page loads: the space and the ancestors are known (from the sidebar's cache) but the title of
 * the current page is not. No separator may hang after the last crumb then, and the current crumb appears with the title.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Breadcrumbs } from "../../web/src/components/page/Breadcrumbs.js";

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

async function render(title: string | null, ancestors: { id: string; title: string }[]) {
    await act(async () =>
        root.render(
            createElement(
                MantineProvider,
                null,
                createElement(
                    MemoryRouter,
                    null,
                    createElement(Breadcrumbs, { space: { key: "instr", name: "Інструкції", icon: null }, ancestors, title, nodes: null }),
                ),
            ),
        ),
    );
}

/** The classes of the list items, in order. */
const items = () => [...container.querySelectorAll("ol > li")].map((li) => (li.classList.contains("crumbs-sep") ? "sep" : li.classList.contains("crumbs-current") ? "current" : "crumb"));

describe("breadcrumbs separators", () => {
    it("has no separator after the last crumb while the current title is unknown", async () => {
        await render(null, [{ id: "p1", title: "Батьківська" }]);
        expect(items()).toEqual(["crumb", "sep", "crumb"]);
    });

    it("has no separator after the space alone while the title is unknown", async () => {
        await render(null, []);
        expect(items()).toEqual(["crumb"]);
    });

    it("puts a separator before the current page once its title is known", async () => {
        await render("Поточна", [{ id: "p1", title: "Батьківська" }]);
        expect(items()).toEqual(["crumb", "sep", "crumb", "sep", "current"]);
    });
});

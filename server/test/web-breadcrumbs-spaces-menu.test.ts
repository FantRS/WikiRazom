// @vitest-environment jsdom
/**
 * The "Інші простори" menu of the breadcrumbs says why it is empty: no other space, or a failed request. The two states
 * must not read the same.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, type SpaceDto } from "../../web/src/api.js";
import { Breadcrumbs } from "../../web/src/components/page/Breadcrumbs.js";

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
if (!("ResizeObserver" in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}

const originalListSpaces = api.listSpaces;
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
    api.listSpaces = originalListSpaces;
});

async function openSpaceMenu(): Promise<void> {
    await act(async () =>
        root.render(
            createElement(
                MantineProvider,
                { env: "test" },
                createElement(
                    MemoryRouter,
                    null,
                    createElement(Breadcrumbs, {
                        space: { key: "instr", name: "Інструкції", icon: null },
                        ancestors: [],
                        title: "Сторінка",
                        nodes: null,
                    }),
                ),
            ),
        ),
    );
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Інші простори"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
        trigger!.click();
    });
    // Let the request started by opening the menu settle.
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

describe("breadcrumbs space menu", () => {
    it("says there is no other space when the current one is the only one", async () => {
        api.listSpaces = async () => [{ id: "s1", key: "instr", name: "Інструкції" } as unknown as SpaceDto];
        await openSpaceMenu();
        expect(document.body.textContent).toContain("Немає інших просторів");
        expect(document.body.textContent).not.toContain("Не вдалося завантажити простори");
    });

    it("says the spaces did not load, and does not claim there are none", async () => {
        api.listSpaces = async () => {
            throw new Error("boom");
        };
        await openSpaceMenu();
        expect(document.body.textContent).toContain("Не вдалося завантажити простори");
        expect(document.body.textContent).not.toContain("Немає інших просторів");
    });
});

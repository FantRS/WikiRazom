// @vitest-environment jsdom
/**
 * The "Почніть тут" picker: a tree that failed to load says so and offers a retry (it does not spin forever), and the picks
 * the person made survive a new space object while the dialog is open.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceDto, TreeNode } from "../../web/src/api.js";
import { PinnedPagesModal } from "../../web/src/components/space/PinnedPagesModal.js";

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
// The autosize textarea listens to document.fonts, which jsdom does not have.
if (!("fonts" in document)) {
    Object.defineProperty(document, "fonts", {
        value: { addEventListener: () => {}, removeEventListener: () => {}, ready: Promise.resolve() },
    });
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

const space = (pinnedPageIds: string[] = []): SpaceDto =>
    ({ id: "s1", key: "INSTR", name: "Інструкції", description: "", icon: "book", cover: "", level: "admin", pageCount: 2, pinnedPageIds, owners: [] }) as unknown as SpaceDto;

const pages = [
    { id: "p1", title: "Перша", icon: "", status: "published" },
    { id: "p2", title: "Друга", icon: "", status: "published" },
] as unknown as TreeNode[];

function element(props: Partial<Parameters<typeof PinnedPagesModal>[0]> & { space: SpaceDto }) {
    return createElement(
        MantineProvider,
        { env: "test" },
        createElement(PinnedPagesModal, { opened: true, onClose: () => {}, pages: undefined, onSaved: () => {}, ...props }),
    );
}

const checkboxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

describe("pinned pages picker", () => {
    it("says the tree did not load and offers a retry", async () => {
        const retry = vi.fn();
        await act(async () =>
            root.render(element({ space: space(), pages: undefined, pagesError: new Error("boom"), onRetryPages: retry })),
        );
        expect(document.body.textContent).toContain("Не вдалося завантажити сторінки");
        const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Повторити");
        expect(button).toBeDefined();
        await act(async () => button!.click());
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it("shows a loading state, not an error, while the tree loads", async () => {
        await act(async () => root.render(element({ space: space(), pages: undefined })));
        expect(document.body.textContent).not.toContain("Не вдалося завантажити сторінки");
        expect([...document.querySelectorAll("button")].some((item) => item.textContent === "Повторити")).toBe(false);
    });

    it("keeps the picks when the space object changes while the dialog is open", async () => {
        await act(async () => root.render(element({ space: space(), pages })));
        expect(checkboxes()).toHaveLength(2);
        await act(async () => checkboxes()[0].click());
        expect(checkboxes()[0].checked).toBe(true);

        // A save elsewhere or a refetch hands in an equal but new space object.
        await act(async () => root.render(element({ space: space(), pages })));
        expect(checkboxes()[0].checked).toBe(true);
    });

    it("starts from the saved pins when it opens", async () => {
        await act(async () => root.render(element({ space: space(["p2"]), pages })));
        expect(checkboxes().map((input) => input.checked)).toEqual([false, true]);
    });
});

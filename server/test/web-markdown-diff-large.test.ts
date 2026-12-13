// @vitest-environment jsdom
/**
 * A large document (over LARGE_DIFF_LINES) is compared on the server's line diff. When that comparison fails, the error
 * is shown alone: the rows loaded for the earlier versions stay out of sight, since their labels no longer match the texts.
 */
import { MantineProvider } from "@mantine/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DiffLine } from "../../web/src/api.js";
import { MarkdownDiff } from "../../web/src/components/MarkdownDiff.js";
import { LARGE_DIFF_LINES } from "../../web/src/components/diff/diffModel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no matchMedia or ResizeObserver; Mantine and the diff view look for them when they mount.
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
// The diff view measures text on a canvas, which jsdom does not implement.
HTMLCanvasElement.prototype.getContext = (() => ({ font: "", measureText: (text: string) => ({ width: text.length * 8 }) })) as never;

/** A document one line longer than the limit; the suffix tells the versions apart. */
const bigText = (suffix: string) => Array.from({ length: LARGE_DIFF_LINES + 1 }, (_, i) => `рядок ${i}`).join("\n") + suffix;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

function render(oldText: string, newText: string, loadFallback: () => Promise<DiffLine[]>) {
    return createElement(
        MantineProvider,
        null,
        createElement(MarkdownDiff, { oldText, newText, oldLabel: "v3", newLabel: "Пропозиція", loadFallback }),
    );
}

async function show(element: ReturnType<typeof render>) {
    await act(async () => {
        root!.render(element);
        await settle();
    });
}

beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    root = null;
    container = null;
});

describe("MarkdownDiff for a large document", () => {
    it("shows the server's rows when the comparison works", async () => {
        await show(render(bigText("А"), bigText("Б"), async () => [{ op: "del", text: "старий рядок" }]));
        expect(container!.textContent).toContain("старий рядок");
        expect(container!.textContent).not.toContain("Не вдалося побудувати порівняння");
    });

    it("shows only the error when a later comparison fails, not the rows of the one before", async () => {
        await show(render(bigText("А"), bigText("Б"), async () => [{ op: "del", text: "старий рядок" }]));
        expect(container!.textContent).toContain("старий рядок");

        await show(
            render(bigText("Б"), bigText("В"), async () => {
                throw new Error("збій порівняння");
            }),
        );
        expect(container!.textContent).toContain("Не вдалося побудувати порівняння");
        expect(container!.textContent).not.toContain("старий рядок");
    });

    it("shows the error when the first comparison fails", async () => {
        await show(
            render(bigText("А"), bigText("Б"), async () => {
                throw new Error("збій порівняння");
            }),
        );
        expect(container!.textContent).toContain("Не вдалося побудувати порівняння");
    });
});

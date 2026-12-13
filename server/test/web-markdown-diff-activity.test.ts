// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { Activity, act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MarkdownDiff } from "../../web/src/components/MarkdownDiff.js";

// Mantine tabs keep their panels mounted inside a React <Activity>. Hiding one runs its effect cleanups while its state
// survives, and the diff library clears the diff file in such a cleanup. A diff that was shown, hidden and shown again
// used to read the cleared file and throw ("Cannot read properties of undefined (reading 'lineNumber')"), and the route
// error card replaced the page. Seen on the proposal page: "Зміни" → "Попередній перегляд" → "Зміни". The history tab of a
// page did not fail the same way, but it hosts the same component.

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

const OLD_TEXT ="# Заголовок\n\nперший рядок\nдругий рядок\n";
const NEW_TEXT = "# Заголовок\n\nперший рядок\nзмінений рядок\nтретій рядок\n";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let errors: unknown[];

const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((done) => setTimeout(done, 0));
};

function diff(mode: "visible" | "hidden"): ReactNode {
    return createElement(
        MantineProvider,
        null,
        createElement(Activity, {
            mode,
            children: createElement(MarkdownDiff, { oldText: OLD_TEXT, newText: NEW_TEXT, oldLabel: "v1", newLabel: "Пропозиція" }),
        }),
    );
}

async function show(mode: "visible" | "hidden"): Promise<void> {
    await act(async () => {
        root?.render(diff(mode));
        await settle();
    });
}

beforeEach(() => {
    errors = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container, { onUncaughtError: (error) => errors.push(error), onCaughtError: (error) => errors.push(error) });
});

afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    root = null;
    container = null;
});

describe("MarkdownDiff inside a hidden-and-shown <Activity>", () => {
    it("renders the changed lines the first time", async () => {
        await show("visible");
        expect(errors).toEqual([]);
        expect(container?.textContent).toContain("змінений рядок");
    });

    it("renders them again after the panel was hidden and shown", async () => {
        await show("visible");
        await show("hidden");
        await show("visible");
        expect(errors).toEqual([]);
        expect(container?.textContent).toContain("змінений рядок");
        expect(container?.textContent).toContain("третій рядок");
    });

    it("survives several rounds of hiding and showing", async () => {
        await show("visible");
        for (let round = 0; round < 3; round++) {
            await show("hidden");
            await show("visible");
        }
        expect(errors).toEqual([]);
        expect(container?.textContent).toContain("змінений рядок");
    });
});

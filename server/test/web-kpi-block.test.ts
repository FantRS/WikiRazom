// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { KpiBlockNode } from "../../web/src/editor/KpiBlock.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no matchMedia; MantineProvider reads the colour scheme through it.
beforeAll(() => {
    if (typeof window.matchMedia === "function") return;
    Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }),
    });
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

// Renders one kpi block the way the editor does: the block node with an editor that can (or cannot) be edited.
function renderBlock(spec: string, isEditable: boolean): HTMLDivElement {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const editor = { isEditable, updateBlock: () => undefined } as unknown as Parameters<typeof KpiBlockNode>[0]["editor"];
    act(() => {
        root!.render(createElement(MantineProvider, null, createElement(KpiBlockNode, { block: { id: "b1", props: { spec } }, editor })));
    });
    return container;
}

afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
});

// Expected: a broken block offered a sample with invented figures ("128", "4,2") to edit, and saving replaced the content with them.
// Actual: a broken block shows its raw text read-only, and no editor and no sample are offered.
describe("KpiBlockNode: a broken block is never replaced by sample figures", () => {
    const broken = '{ "items": [ { "label": "Зламаний", "value": } ] }';

    it("shows the error and the raw text, and offers no edit button", () => {
        const html = renderBlock(broken, true).textContent ?? "";
        expect(html).toContain("Не вдалося показати ключові показники");
        expect(html).toContain("Зламаний");
        expect(html).toContain("Редагування недоступне, поки блок не виправлено");
        expect(html).not.toContain("Редагувати показники");
        expect(html).not.toMatch(/128|4,2|1,24/);
    });

    it("a valid block shows its cards and, when editable, the edit button", () => {
        const spec = JSON.stringify({ items: [{ label: "Клієнти", value: "42" }] });
        const html = renderBlock(spec, true).textContent ?? "";
        expect(html).toContain("Клієнти");
        expect(html).toContain("42");
        expect(html).toContain("Редагувати показники");
    });

    it("a broken block in read mode has no hint about editing", () => {
        const html = renderBlock(broken, false).textContent ?? "";
        expect(html).toContain("Не вдалося показати ключові показники");
        expect(html).not.toContain("Редагування недоступне");
    });
});

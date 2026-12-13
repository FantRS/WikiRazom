// @vitest-environment jsdom
/**
 * The sidebar tree is one Tab stop (roving tabindex): Tab enters it at one row and leaves it after that row's own actions.
 * The grip and the "add subpage" button of every other row stay out of the Tab order. A source-level check missed this
 * once (the dnd-kit handle brings its own tabIndex 0), so the rendered rows are counted here.
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TreeNode } from "../../web/src/api.js";
import { TreeLevel } from "../../web/src/components/tree/TreeBranch.js";
import { TreeContext, type TreeContextValue } from "../../web/src/components/tree/TreeContext.js";
import { buildTreeModel } from "../../web/src/components/tree/treeModel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no matchMedia or ResizeObserver; Mantine and dnd-kit look for them when they mount.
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

function node(id: string, parentId: string | null, position: number, level: TreeNode["level"]): TreeNode {
    return { id, parentId, title: id, status: "published", position, level, stale: false, verifiedAt: null, reviewIntervalDays: null };
}

const EXPANDED: ReadonlySet<string> = new Set(["C"]);

function tree(level: TreeNode["level"], tabStopId: string | null) {
    const model = buildTreeModel([node("A", null, 0, level), node("B", null, 1, level), node("C", null, 2, level), node("D", "C", 0, level)], level);
    const context: TreeContextValue = {
        model,
        activePageId: null,
        activeRowRef: createRef<HTMLDivElement>(),
        expanded: EXPANDED,
        toggle: () => {},
        onNavigate: () => {},
        openCreate: () => {},
        tabStopId,
        onItemFocus: () => {},
    };
    return createElement(
        MantineProvider,
        null,
        createElement(MemoryRouter, null, createElement(TreeContext.Provider, { value: context }, createElement(TreeLevel, { parentId: null, depth: 0 }))),
    );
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

/** Every element the Tab key can reach inside the rendered tree, as "row:<id>", "grip:<id>", "add:<id>" or its tag. */
function tabStops(): string[] {
    return [...container.querySelectorAll<HTMLElement>("a, button, [tabindex]")]
        .filter((element) => element.tabIndex >= 0)
        .map((element) => {
            const row = element.closest<HTMLElement>('[role="treeitem"]');
            const id = row?.dataset.treeId ?? "?";
            if (element === row) return `row:${id}`;
            if (element.classList.contains("tree-grip")) return `grip:${id}`;
            if (element.classList.contains("tree-add")) return `add:${id}`;
            return `${element.tagName.toLowerCase()}:${id}`;
        });
}

describe("sidebar tree Tab stops", () => {
    it("an editor reaches one row and that row's own two actions, nothing from the other rows", async () => {
        await act(async () => root.render(tree("edit", "B")));
        expect(tabStops().sort()).toEqual(["add:B", "grip:B", "row:B"]);
    });

    it("the actions follow the Tab stop when it moves to another row", async () => {
        await act(async () => root.render(tree("edit", "D")));
        expect(tabStops().sort()).toEqual(["add:D", "grip:D", "row:D"]);
    });

    it("a reader (no grip, no add button) has the row as the only Tab stop", async () => {
        await act(async () => root.render(tree("read", "A")));
        expect(tabStops()).toEqual(["row:A"]);
    });
});

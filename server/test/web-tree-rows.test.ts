// @vitest-environment jsdom
/**
 * While a page is dragged in the sidebar tree, a row renders only when its own drag state changes. A pointer move that
 * keeps the same drop renders no row at all; a drop that moves to another row renders the rows it left and the row it
 * reached. TreeRow is wrapped with a counter, so the test counts exactly how often each row renders.
 */
import { act, createElement, createRef, useMemo, useState, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../../web/src/api.js";
import { TreeLevel } from "../../web/src/components/tree/TreeBranch.js";
import { TreeContext, TreeDragContext, type TreeContextValue } from "../../web/src/components/tree/TreeContext.js";
import {
    buildTreeModel,
    nextDragView,
    type DragPointer,
    type TreeDragView,
} from "../../web/src/components/tree/treeModel.js";

const renders = vi.hoisted(() => new Map<string, number>());

vi.mock("../../web/src/components/tree/TreeRow", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const TreeRow = actual.TreeRow as ComponentType<{ node: TreeNode }>;
    return {
        ...actual,
        TreeRow: (props: { node: TreeNode }) => {
            renders.set(props.node.id, (renders.get(props.node.id) ?? 0) + 1);
            return createElement(TreeRow, props);
        },
    };
});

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

// A, B and C at the root; D is the only child of C, and C is open, so D is on screen. Rows are 28px tall from y=100.
function node(id: string, parentId: string | null, position: number): TreeNode {
    return {
        id,
        parentId,
        title: id,
        status: "published",
        position,
        level: "edit",
        stale: false,
        verifiedAt: null,
        reviewIntervalDays: null,
    };
}
const model = buildTreeModel([node("A", null, 0), node("B", null, 1), node("C", null, 2), node("D", "C", 0)], "edit");
const OPEN: ReadonlySet<string> = new Set(["C"]);

function at(activeId: string, overId: string, centerY: number): DragPointer {
    return { activeId, overId, centerY, overTop: 100, overHeight: 28 };
}

let pushDrag: (view: TreeDragView | null) => void = () => {};

/** The sidebar's drag state lives above the tree, as PageTree keeps it. */
function Harness() {
    const [drag, setDrag] = useState<TreeDragView | null>(null);
    pushDrag = setDrag;
    const context = useMemo<TreeContextValue>(
        () => ({
            model,
            activePageId: null,
            activeRowRef: createRef<HTMLDivElement>(),
            expanded: OPEN,
            toggle: () => {},
            onNavigate: () => {},
            openCreate: () => {},
            tabStopId: null,
            onItemFocus: () => {},
        }),
        [],
    );
    return createElement(
        MantineProvider,
        null,
        createElement(
            MemoryRouter,
            null,
            createElement(
                TreeContext.Provider,
                { value: context },
                createElement(
                    TreeDragContext.Provider,
                    { value: drag },
                    createElement(TreeLevel, { parentId: null, depth: 0 }),
                ),
            ),
        ),
    );
}

const IDS = ["A", "B", "C", "D"];
const counts = () => Object.fromEntries(IDS.map((id) => [id, renders.get(id) ?? 0]));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    renders.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

describe("sidebar rows during a drag", () => {
    it("renders every visible row once on mount", async () => {
        await act(async () => root.render(createElement(Harness)));
        expect(counts()).toEqual({ A: 1, B: 1, C: 1, D: 1 });
    });

    it("re-renders only the rows whose drag state changed, none for a pointer move that keeps the drop", async () => {
        await act(async () => root.render(createElement(Harness)));

        // A starts moving and hovers the middle of B: A is the dragged row, B receives the drop.
        const started = nextDragView(null, at("A", "B", 114), model, OPEN);
        await act(async () => pushDrag(started));
        expect(counts()).toEqual({ A: 2, B: 2, C: 1, D: 1 });

        // The pointer keeps moving inside B's middle zone: the drop is unchanged, so nothing renders.
        const settled = counts();
        await act(async () => pushDrag(nextDragView(started, at("A", "B", 116), model, OPEN)));
        await act(async () => pushDrag(nextDragView(started, at("A", "B", 110), model, OPEN)));
        expect(counts()).toEqual(settled);

        // The pointer moves to the top of C: B stops being the target, C becomes it. A keeps its own state.
        await act(async () => pushDrag(nextDragView(started, at("A", "C", 102), model, OPEN)));
        expect(counts()).toEqual({ A: 2, B: 3, C: 2, D: 1 });

        // The drag ends: only A (no longer dragged) and C (no longer a target) render again.
        await act(async () => pushDrag(null));
        expect(counts()).toEqual({ A: 3, B: 3, C: 3, D: 1 });
    });
});

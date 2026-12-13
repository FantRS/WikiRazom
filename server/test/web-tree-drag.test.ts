import { describe, expect, it } from "vitest";
import type { TreeNode } from "../../web/src/api.js";
import {
    buildTreeModel,
    nextDragView,
    rowDragOf,
    samePlan,
    type DragPointer,
    type DropPlan,
    type TreeModel,
} from "../../web/src/components/tree/treeModel.js";

// The sidebar tree while a page is dragged: A, B and C at the root, with D the only child of C. Each row is 28px tall
// and starts at y=100, so its top quarter is "before" (y < 107), its middle half nests (107 to 121) and its bottom
// quarter is "after" (y > 121).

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

const model: TreeModel = buildTreeModel(
    [node("A", null, 0), node("B", null, 1), node("C", null, 2), node("D", "C", 0)],
    "edit",
);
const FOLDED: ReadonlySet<string> = new Set<string>();

/** The pointer while `activeId` is dragged over the row `overId`, its centre at `centerY`. */
function at(activeId: string, overId: string, centerY: number): DragPointer {
    return { activeId, overId, centerY, overTop: 100, overHeight: 28 };
}

describe("nextDragView: a drag re-renders only when its drop changes", () => {
    it("returns the same view while the pointer moves inside one row's zone", () => {
        const first = nextDragView(null, at("A", "C", 112), model, FOLDED);
        expect(first?.plan).toMatchObject({ kind: "move", mode: "nest", targetId: "C", parentId: "C", index: 1 });

        expect(nextDragView(first, at("A", "C", 116), model, FOLDED)).toBe(first);
        expect(nextDragView(first, at("A", "C", 110), model, FOLDED)).toBe(first);
    });

    it("returns a new view when the pointer crosses into another zone of the same row", () => {
        const nest = nextDragView(null, at("A", "C", 114), model, FOLDED);
        const before = nextDragView(nest, at("A", "C", 102), model, FOLDED);

        expect(before).not.toBe(nest);
        expect(before?.plan).toMatchObject({ kind: "move", mode: "before", targetId: "C", parentId: null, index: 1 });
    });

    it("returns a new view when the pointer moves to another row", () => {
        const onC = nextDragView(null, at("A", "C", 114), model, FOLDED);
        const onB = nextDragView(onC, at("A", "B", 114), model, FOLDED);

        expect(onB).not.toBe(onC);
        expect(onB).toMatchObject({ overId: "B", plan: { kind: "move", mode: "nest", targetId: "B" } });
    });

    it("re-plans a resting pointer when the row under it opens: after the row becomes its first child", () => {
        const folded = nextDragView(null, at("A", "C", 124), model, FOLDED);
        expect(folded?.plan).toMatchObject({ kind: "move", mode: "after", targetId: "C", parentId: null, index: 2 });

        const open = nextDragView(folded, at("A", "C", 124), model, new Set(["C"]));
        expect(open).not.toBe(folded);
        expect(open?.plan).toMatchObject({ kind: "move", mode: "child", targetId: "C", parentId: "C", index: 0 });
    });

    it("returns nothing once the pointer is gone", () => {
        const view = nextDragView(null, at("A", "C", 114), model, FOLDED);
        expect(nextDragView(view, null, model, FOLDED)).toBeNull();
        expect(nextDragView(null, null, model, FOLDED)).toBeNull();
    });

    it("never plans a drop onto the dragged subtree, and keeps that subtree for the rows to read", () => {
        const view = nextDragView(null, at("C", "D", 114), model, new Set(["C"]));

        expect(view?.plan).toBeNull();
        expect(view?.overId).toBe("D");
        expect(view?.subtree).toEqual(new Set(["C", "D"]));
    });
});

describe("samePlan", () => {
    const nestC: DropPlan = { kind: "move", mode: "nest", targetId: "C", parentId: "C", index: 1 };

    it("treats two empty plans, and two plans with the same move, as the same", () => {
        expect(samePlan(null, null)).toBe(true);
        expect(samePlan(nestC, { ...nestC })).toBe(true);
        expect(samePlan({ kind: "blocked", targetId: "B" }, { kind: "blocked", targetId: "B" })).toBe(true);
    });

    it("tells apart a different mode, target, parent or index, a blocked target, and an empty plan", () => {
        expect(samePlan(nestC, null)).toBe(false);
        expect(samePlan(nestC, { ...nestC, mode: "after" })).toBe(false);
        expect(samePlan(nestC, { ...nestC, targetId: "B" })).toBe(false);
        expect(samePlan(nestC, { ...nestC, parentId: null })).toBe(false);
        expect(samePlan(nestC, { ...nestC, index: 2 })).toBe(false);
        expect(samePlan(nestC, { kind: "blocked", targetId: "C" })).toBe(false);
        expect(samePlan({ kind: "blocked", targetId: "B" }, { kind: "blocked", targetId: "C" })).toBe(false);
    });
});

describe("rowDragOf: what one row is told about the drag", () => {
    it("marks the dragged row, the row that receives the drop, and the rest as idle", () => {
        const view = nextDragView(null, at("A", "B", 114), model, FOLDED);

        expect(rowDragOf(view, "A")).toEqual({ isDragged: true, isInSubtree: false, dropMode: null });
        expect(rowDragOf(view, "B")).toEqual({ isDragged: false, isInSubtree: false, dropMode: "nest" });
        expect(rowDragOf(view, "C")).toEqual({ isDragged: false, isInSubtree: false, dropMode: null });
        expect(rowDragOf(null, "B")).toEqual({ isDragged: false, isInSubtree: false, dropMode: null });
    });

    it("marks the pages below the dragged page as in its subtree", () => {
        const view = nextDragView(null, at("C", "D", 114), model, new Set(["C"]));

        expect(rowDragOf(view, "C")).toEqual({ isDragged: true, isInSubtree: false, dropMode: null });
        expect(rowDragOf(view, "D")).toEqual({ isDragged: false, isInSubtree: true, dropMode: null });
    });
});

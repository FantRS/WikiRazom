import { describe, expect, it } from "vitest";
import type { TreeNode } from "../../web/src/api.js";
import { treeKeyAction, visibleTreeRows, type TreeKeyRow } from "../../web/src/components/tree/treeKeys.js";
import { buildTreeModel } from "../../web/src/components/tree/treeModel.js";

// Keyboard model of the sidebar tree (WAI-ARIA tree pattern). The tree:
//   A ─ A1
//     └ A2 ─ A2a
//   B
//   C ─ C1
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
const model = buildTreeModel(
    [node("A", null, 0), node("A1", "A", 0), node("A2", "A", 1), node("A2a", "A2", 0), node("B", null, 1), node("C", null, 2), node("C1", "C", 0)],
    "edit",
);

const rowsWith = (open: string[]): TreeKeyRow[] => visibleTreeRows(model, new Set(open));

describe("visible rows of the page tree", () => {
    it("lists only the pages whose ancestors are open, in drawing order", () => {
        expect(rowsWith(["A"]).map((row) => [row.id, row.level])).toEqual([
            ["A", 1],
            ["A1", 2],
            ["A2", 2],
            ["B", 1],
            ["C", 1],
        ]);
    });

    it("marks which rows can open and which are open", () => {
        const rows = rowsWith(["A", "A2"]);
        expect(rows.find((row) => row.id === "A")).toMatchObject({ expandable: true, expanded: true });
        expect(rows.find((row) => row.id === "A2")).toMatchObject({ expandable: true, expanded: true });
        expect(rows.find((row) => row.id === "B")).toMatchObject({ expandable: false, expanded: false });
        expect(rows.find((row) => row.id === "C")).toMatchObject({ expandable: true, expanded: false });
    });
});

describe("keys on a tree row", () => {
    const rows = rowsWith(["A", "A2"]); // A, A1, A2, A2a, B, C
    const at = (id: string) => rows.findIndex((row) => row.id === id);

    it("moves between visible rows with ArrowDown and ArrowUp, and stops at the ends", () => {
        expect(treeKeyAction(rows, at("A"), "ArrowDown")).toEqual({ kind: "focus", id: "A1" });
        expect(treeKeyAction(rows, at("A1"), "ArrowUp")).toEqual({ kind: "focus", id: "A" });
        expect(treeKeyAction(rows, at("A"), "ArrowUp")).toBeNull();
        expect(treeKeyAction(rows, at("C"), "ArrowDown")).toBeNull();
    });

    it("opens a folded row with ArrowRight, and enters an open row at its first child", () => {
        expect(treeKeyAction(rows, at("C"), "ArrowRight")).toEqual({ kind: "toggle", id: "C" });
        expect(treeKeyAction(rows, at("A"), "ArrowRight")).toEqual({ kind: "focus", id: "A1" });
        expect(treeKeyAction(rows, at("A2"), "ArrowRight")).toEqual({ kind: "focus", id: "A2a" });
    });

    it("does nothing with ArrowRight on a page without children", () => {
        expect(treeKeyAction(rows, at("B"), "ArrowRight")).toBeNull();
        expect(treeKeyAction(rows, at("A1"), "ArrowRight")).toBeNull();
    });

    it("closes an open row with ArrowLeft, and otherwise goes to the parent row", () => {
        expect(treeKeyAction(rows, at("A"), "ArrowLeft")).toEqual({ kind: "toggle", id: "A" });
        expect(treeKeyAction(rows, at("A1"), "ArrowLeft")).toEqual({ kind: "focus", id: "A" });
        expect(treeKeyAction(rows, at("A2a"), "ArrowLeft")).toEqual({ kind: "focus", id: "A2" });
        expect(treeKeyAction(rows, at("B"), "ArrowLeft")).toBeNull();
    });

    it("goes to the first and the last visible row with Home and End", () => {
        expect(treeKeyAction(rows, at("C"), "Home")).toEqual({ kind: "focus", id: "A" });
        expect(treeKeyAction(rows, at("A1"), "End")).toEqual({ kind: "focus", id: "C" });
    });

    it("opens the page with Enter, and leaves other keys to the browser", () => {
        expect(treeKeyAction(rows, at("B"), "Enter")).toEqual({ kind: "open", id: "B" });
        expect(treeKeyAction(rows, at("B"), "a")).toBeNull();
        expect(treeKeyAction(rows, -1, "ArrowDown")).toBeNull();
    });
});

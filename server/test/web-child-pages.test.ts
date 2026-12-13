import { describe, expect, it } from "vitest";
import { childCards } from "../../web/src/components/childPagesModel.js";
import type { TreeNode } from "../../web/src/api.js";

const PAGE = "page:p";

function node(id: string, parentId: string | null, position: number): TreeNode {
    return {
        id,
        parentId,
        title: id,
        status: "published",
        position,
        level: "read",
        stale: false,
        verifiedAt: null,
        reviewIntervalDays: null,
    };
}

describe("childCards", () => {
    it("lists only the direct children of the page, in position order, whatever the input order", () => {
        const nodes = [
            node(PAGE, null, 0),
            node("page:c2", PAGE, 2),
            node("page:g1", "page:c1", 0),
            node("page:c1", PAGE, 1),
            node("page:c3", PAGE, 0),
            node("page:other", null, 1),
        ];
        const ids = childCards(nodes, PAGE).map((card) => card.node.id);
        expect(ids).toEqual(["page:c3", "page:c1", "page:c2"]);
    });

    it("counts each child's own children, not the page's", () => {
        const nodes = [
            node(PAGE, null, 0),
            node("page:c1", PAGE, 0),
            node("page:c2", PAGE, 1),
            node("page:c3", PAGE, 2),
            node("page:g1", "page:c1", 0),
            node("page:g2", "page:c1", 1),
            node("page:g3", "page:c3", 0),
            node("page:gg1", "page:g3", 0),
        ];
        const counts = Object.fromEntries(childCards(nodes, PAGE).map((card) => [card.node.id, card.grandchildCount]));
        expect(counts).toEqual({ "page:c1": 2, "page:c2": 0, "page:c3": 1 });
    });

    it("returns nothing for a leaf page, an unknown page, or an empty tree", () => {
        const nodes = [node(PAGE, null, 0), node("page:c1", PAGE, 0)];
        expect(childCards(nodes, "page:c1")).toEqual([]);
        expect(childCards(nodes, "page:missing")).toEqual([]);
        expect(childCards([], PAGE)).toEqual([]);
    });

    it("does not reorder the nodes it was given", () => {
        const nodes = [node("page:c2", PAGE, 2), node(PAGE, null, 0), node("page:c1", PAGE, 1)];
        const before = nodes.map((n) => n.id);
        childCards(nodes, PAGE);
        expect(nodes.map((n) => n.id)).toEqual(before);
    });
});

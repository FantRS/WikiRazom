import type { TreeNode } from "../api";

/** A direct child of the page, with how many pages sit directly under it (the card's "N підсторінок" label). */
export interface ChildCard {
    node: TreeNode;
    grandchildCount: number;
}

/**
 * Direct children of `pageId` in position order, each with its own child count. One pass over the nodes builds the
 * counts, so the cost grows with the number of pages, not with children times pages.
 */
export function childCards(nodes: readonly TreeNode[], pageId: string): ChildCard[] {
    const countByParent = new Map<string | null, number>();
    const children: TreeNode[] = [];
    for (const node of nodes) {
        countByParent.set(node.parentId, (countByParent.get(node.parentId) ?? 0) + 1);
        if (node.parentId === pageId) children.push(node);
    }
    children.sort((a, b) => a.position - b.position);
    return children.map((node) => ({ node, grandchildCount: countByParent.get(node.id) ?? 0 }));
}

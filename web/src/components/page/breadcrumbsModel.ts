import type { TreeNode } from "../../api";

// Rules of the breadcrumbs (Breadcrumbs.tsx) without the DOM, so they can be tested directly.

/** Most pages one sibling menu lists. The current page is always among them. */
export const SIBLING_LIMIT = 14;

/**
 * The pages on one level of the tree (children of `parentId`, null for the space root), in position order. A level with
 * more than SIBLING_LIMIT pages is cut down to SIBLING_LIMIT, and the current page replaces the last one when the cut
 * would hide it.
 */
export function siblingPages(nodes: readonly TreeNode[], parentId: string | null, currentId: string): TreeNode[] {
    const level = nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.position - b.position);
    if (level.length <= SIBLING_LIMIT) return level;
    const head = level.slice(0, SIBLING_LIMIT);
    if (head.some((node) => node.id === currentId)) return head;
    const current = level.find((node) => node.id === currentId);
    return current ? [...head.slice(0, SIBLING_LIMIT - 1), current] : head;
}

/**
 * On narrow screens a trail of two or more crumbs keeps only its last crumb (the nearest parent) in view; the others move
 * behind "…". A single crumb (the space of a top-level page) has nothing to hide.
 */
export function collapseTrail<T>(trail: readonly T[], compact: boolean): { hidden: T[]; shown: T[] } {
    if (!compact || trail.length < 2) return { hidden: [], shown: [...trail] };
    return { hidden: trail.slice(0, -1), shown: trail.slice(-1) };
}

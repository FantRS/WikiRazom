/**
 * Prepares a BlockNote block tree for Markdown, which can only express nesting for list items.
 *
 * Rules:
 *  - a list item (bullet, numbered, check) keeps its children as nested blocks while they are list items;
 *  - any other child (of any block) is lifted out to become a following sibling at the parent's level;
 *  - once one child is lifted, every later sibling is lifted too, so the document order is kept;
 *  - nothing is dropped; lifted blocks keep their own children, processed by the same rules;
 *  - a collapsible block (toggle) keeps every child as its body, processed by the same rules: its Markdown form holds
 *    any blocks (server/src/content/collapsible.ts).
 *
 * Pure and framework-free: no BlockNote import, so it runs in the browser and in server tests alike.
 */

import { COLLAPSIBLE_TYPE } from "../../server/src/content/collapsible.js";

export interface NestableBlock {
    type?: string;
    children?: readonly NestableBlock[];
}

const LIST_TYPES: ReadonlySet<string> = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);

function isList(block: NestableBlock): boolean {
    return LIST_TYPES.has(block.type ?? "");
}

/** Returns a tree in which every block can be written as Markdown. Input blocks are not mutated. */
export function flattenForMarkdown<T extends NestableBlock>(blocks: readonly T[]): T[] {
    return blocks.flatMap((block) => flattenBlock(block));
}

/** True when flattenForMarkdown would move at least one block to another level. */
export function hasUnrepresentableNesting(blocks: readonly NestableBlock[]): boolean {
    return blocks.some((block) => {
        const children = block.children ?? [];
        if (children.length === 0) return false;
        if (block.type === COLLAPSIBLE_TYPE) return hasUnrepresentableNesting(children);
        if (!isList(block)) return true;
        return children.some((child) => !isList(child)) || hasUnrepresentableNesting(children);
    });
}

/** The block first, then the blocks that must follow it at the same level. */
function flattenBlock<T extends NestableBlock>(block: T): T[] {
    const children = block.children;
    if (!children || children.length === 0) return [block];
    if (block.type === COLLAPSIBLE_TYPE) return [{ ...block, children: flattenForMarkdown(children as T[]) }];

    // Children are flattened first; their lifted blocks are siblings of the child, hence also children of this block.
    const items = children.flatMap((child) => flattenBlock(child as T));
    const nestable = isList(block);
    const kept: T[] = [];
    const lifted: T[] = [];
    for (const item of items) {
        if (lifted.length === 0 && nestable && isList(item)) kept.push(item);
        else lifted.push(item);
    }
    return [{ ...block, children: kept }, ...lifted];
}

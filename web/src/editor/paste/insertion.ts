/*
 * Where the blocks of a paste go. Pure: it reads a block tree (id, type, content, children) and says what the editor
 * should do; handler.ts applies the plan with the editor's own operations, and the tests apply it to a tree.
 *
 *   - The cursor block is an empty paragraph: the pasted blocks replace it.
 *   - The pasted content starts with a plain paragraph and the cursor is in a text block: the paragraph's text joins the
 *     text at the cursor, and the rest goes after.
 *   - Otherwise the pasted blocks are inserted after the cursor block. Blocks that are not list items go to the top
 *     level, after the list the cursor is in, so a table never lands inside a list item. List items pasted after a list
 *     item stay at its level.
 */

/** The fields the planner reads. Editor blocks and the test trees both have them. */
export interface PlanBlock {
    id: string;
    type: string;
    content?: unknown;
    children?: readonly PlanBlock[];
}

export type PastePlan<T extends PlanBlock = PlanBlock> =
    | { kind: "replace"; target: string; blocks: readonly T[] }
    | { kind: "insert"; after: string | null; blocks: readonly T[]; merge: { into: string; inline: readonly unknown[] } | null };

const LIST_TYPES: ReadonlySet<string> = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);
/** Blocks whose text takes the text of a pasted paragraph. */
const TEXT_TYPES: ReadonlySet<string> = new Set(["paragraph", "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem"]);

export function planPaste<T extends PlanBlock>(doc: readonly PlanBlock[], cursorId: string | undefined, pasted: readonly T[]): PastePlan<T> {
    const cursor = cursorId === undefined ? undefined : findBlock(doc, cursorId);
    const first = pasted[0];
    if (cursor && isEmptyParagraph(cursor)) return { kind: "replace", target: cursor.id, blocks: pasted };

    const mergesFirst = cursor !== undefined && first !== undefined && first.type === "paragraph" && TEXT_TYPES.has(cursor.type);
    const blocks = mergesFirst ? pasted.slice(1) : pasted;
    const merge = mergesFirst && cursor ? { into: cursor.id, inline: inlineOf(first) } : null;
    return { kind: "insert", after: cursor ? placementAfter(doc, cursor, blocks) : null, blocks, merge };
}

/**
 * Applies a plan to a tree and returns the new tree. The merge appends to the cursor block (the cursor is at its end in a
 * paste that the tests simulate); the editor inserts at the real cursor.
 */
export function applyPastePlan<T extends PlanBlock>(doc: readonly PlanBlock[], plan: PastePlan<T>): PlanBlock[] {
    if (plan.kind === "replace") return replaceIn(doc, plan.target, plan.blocks);
    let next = doc.slice();
    if (plan.merge) next = mapBlock(next, plan.merge.into, (block) => ({ ...block, content: [...inlineOf(block), ...plan.merge!.inline] }));
    if (plan.blocks.length === 0) return next;
    if (plan.after === null) return [...next, ...plan.blocks];
    return insertAfter(next, plan.after, plan.blocks);
}

function placementAfter(doc: readonly PlanBlock[], cursor: PlanBlock, blocks: readonly PlanBlock[]): string {
    if (blocks.length === 0) return cursor.id;
    if (LIST_TYPES.has(cursor.type) && blocks.every((block) => LIST_TYPES.has(block.type))) return cursor.id;
    return runEndId(doc, cursor.id);
}

/** The last top-level block of the run that holds the block: the block itself, or the last item of its top-level list. */
function runEndId(doc: readonly PlanBlock[], id: string): string {
    const index = doc.findIndex((block) => block.id === id || containsId(block, id));
    if (index < 0) return doc[doc.length - 1]?.id ?? id;
    let end = index;
    if (LIST_TYPES.has(doc[index].type)) {
        while (end + 1 < doc.length && LIST_TYPES.has(doc[end + 1].type)) end++;
    }
    return doc[end].id;
}

function findBlock(blocks: readonly PlanBlock[], id: string): PlanBlock | undefined {
    for (const block of blocks) {
        if (block.id === id) return block;
        const inner = block.children ? findBlock(block.children, id) : undefined;
        if (inner) return inner;
    }
    return undefined;
}

function containsId(block: PlanBlock, id: string): boolean {
    return (block.children ?? []).some((child) => child.id === id || containsId(child, id));
}

function inlineOf(block: { content?: unknown } | undefined): readonly unknown[] {
    return Array.isArray(block?.content) ? (block?.content as unknown[]) : [];
}

function isEmptyParagraph(block: PlanBlock): boolean {
    return block.type === "paragraph" && inlineOf(block).every((item) => {
        const node = item as { type?: unknown; text?: unknown };
        return node.type === "text" && node.text === "";
    });
}

function mapBlock(blocks: readonly PlanBlock[], id: string, change: (block: PlanBlock) => PlanBlock): PlanBlock[] {
    return blocks.map((block) => {
        if (block.id === id) return change(block);
        return block.children ? { ...block, children: mapBlock(block.children, id, change) } : block;
    });
}

function replaceIn(blocks: readonly PlanBlock[], id: string, replacement: readonly PlanBlock[]): PlanBlock[] {
    return blocks.flatMap((block) => {
        if (block.id === id) return [...replacement];
        return [block.children ? { ...block, children: replaceIn(block.children, id, replacement) } : block];
    });
}

function insertAfter(blocks: readonly PlanBlock[], id: string, inserted: readonly PlanBlock[]): PlanBlock[] {
    const out: PlanBlock[] = [];
    for (const block of blocks) {
        if (block.id === id) {
            out.push(block, ...inserted);
            continue;
        }
        out.push(block.children ? { ...block, children: insertAfter(block.children, id, inserted) } : block);
    }
    return out;
}

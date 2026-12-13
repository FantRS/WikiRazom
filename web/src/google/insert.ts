/*
 * Puts imported content into the open editor at the cursor. Blocks come from Markdown through the editor's own parser, so
 * tables, charts and alerts are the same blocks as when typed.
 */
import type { BlockNoteEditor, PartialBlock } from "@blocknote/core";
import { stringifyChartSpec, type ChartSpec } from "../editor/chartSpec";
import { fromMarkdown } from "../editor/markdown";

type AnyEditor = BlockNoteEditor<any, any, any>;
export type Blocks = PartialBlock<any, any, any>[];

/** Editor blocks of a Markdown text. */
export function markdownBlocks(editor: AnyEditor, markdown: string): Blocks {
    return fromMarkdown(editor, markdown) as unknown as Blocks;
}

/** A chart block with the given spec: the same block the chart button of the insert menu adds, filled with the data. */
export function chartBlocks(spec: ChartSpec): Blocks {
    return [{ type: "chart", props: { spec: stringifyChartSpec(spec) } }];
}

/**
 * Inserts the blocks after the cursor's block. An empty paragraph at the cursor is replaced instead, so an import into a
 * blank line does not leave the line behind. The cursor ends after the last inserted block.
 */
export function insertBlocksAtCursor(editor: AnyEditor, blocks: Blocks): void {
    if (blocks.length === 0) return;
    let cursor: { id: string; type: string; content?: unknown } | undefined;
    try {
        cursor = editor.getTextCursorPosition().block as unknown as { id: string; type: string; content?: unknown };
    } catch {
        cursor = undefined;
    }

    if (cursor && cursor.type === "paragraph" && Array.isArray(cursor.content) && cursor.content.length === 0) {
        editor.replaceBlocks([cursor.id], blocks);
    } else if (cursor) {
        editor.insertBlocks(blocks, cursor.id, "after");
    } else {
        const last = editor.document[editor.document.length - 1];
        if (last) editor.insertBlocks(blocks, last.id, "after");
        else editor.replaceBlocks(editor.document, blocks);
    }

    const tail = blocks[blocks.length - 1] as { id?: string };
    if (tail.id) {
        try {
            editor.setTextCursorPosition(tail.id, "end");
        } catch {
            // The block is not in the document any more; the cursor stays where the editor puts it.
        }
    }
    editor.focus();
}

/*
 * Where dictated text goes. In the editor it lands at the cursor: plain speech as a run of text in the current block, and
 * speech that AI polish turned into a list or headings as blocks after the current block. In a plain text box it is
 * appended to what is already typed.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { fromMarkdown } from "../editor/markdown";

type AnyEditor = BlockNoteEditor<any, any, any>;

/** Lines that start a list item or a heading: the structure worth turning into blocks. */
const STRUCTURE = /^\s*(?:[-*+]|\d+[.)])\s+\S|^\s*#{1,6}\s+\S/m;

/** The block the cursor is in, or undefined before the editor has a selection. */
function cursorBlock(editor: AnyEditor) {
    try {
        return editor.getTextCursorPosition().block;
    } catch {
        return undefined;
    }
}

/** Inserts dictated text into the editor (see the module comment for the two shapes). */
export function insertDictatedText(editor: AnyEditor, text: string, polished: boolean): void {
    const value = text.trim();
    if (!value) return;

    if (polished && STRUCTURE.test(value)) {
        // fromMarkdown runs editor.tryParseMarkdownToBlocks and maps the wiki's own blocks (charts, diagrams, formulas).
        const blocks = fromMarkdown(editor, value);
        if (blocks.length > 0) {
            const reference = cursorBlock(editor) ?? editor.document[editor.document.length - 1];
            editor.insertBlocks(blocks, reference, "after");
            editor.focus();
            return;
        }
    }

    // One paragraph: line breaks in plain speech become spaces.
    editor.insertInlineContent(value.replace(/\s*\n\s*/g, " "));
    editor.focus();
}

/** Adds dictated text to a plain text value: a space separates it from what is typed, and the result stays within `max`. */
export function appendDictation(current: string, spoken: string, max: number): string {
    const addition = spoken.trim();
    if (!addition) return current;
    const separator = current === "" || /\s$/.test(current) ? "" : " ";
    return `${current}${separator}${addition}`.slice(0, max);
}

import { generateDiffFile, type DiffFile } from "@git-diff-view/file";

// The size limit lives in diffLimits.ts, so screens that only check the size do not load the diff engine.
export { LARGE_DIFF_LINES, countLines, isLargeDiff } from "./diffLimits";

export interface MarkdownDiffModel {
    file: DiffFile;
    added: number;
    removed: number;
}

/**
 * The text with a final line break (an empty text stays empty). Stored texts have none, and a last line without one counts
 * as rewritten when a line is appended after it. The server's proposal diff does the same (server/src/proposal-stats.ts).
 */
export function withFinalBreak(text: string): string {
    return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

/**
 * Added and removed lines of a built diff, blank lines left out: the rule of the proposal list and of the proposal screen
 * (server/src/proposal-stats.ts), so the numbers in the toolbar agree with them.
 */
export function countChangedLines(file: DiffFile): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (let index = 0; index < file.unifiedLineLength; index++) {
        const line = file.getUnifiedLine(index);
        if ((line.value ?? "").trim() === "") continue;
        if (line.newLineNumber && !line.oldLineNumber) added += 1;
        else if (line.oldLineNumber && !line.newLineNumber) removed += 1;
    }
    return { added, removed };
}

/**
 * Builds the diff of two Markdown texts for @git-diff-view/react. Both layouts are computed up front so switching
 * between unified and split does not rebuild the diff.
 */
export function buildMarkdownDiff(oldText: string, newText: string, oldLabel: string, newLabel: string): MarkdownDiffModel {
    const file = generateDiffFile(oldLabel, withFinalBreak(oldText), newLabel, withFinalBreak(newText), "markdown", "markdown");
    file.init();
    file.buildSplitDiffLines();
    file.buildUnifiedDiffLines();
    return { file, ...countChangedLines(file) };
}

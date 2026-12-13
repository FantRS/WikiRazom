/** Above this many lines in the longer text the inline view is replaced by the server line diff. */
export const LARGE_DIFF_LINES = 5000;

export function countLines(text: string): number {
    return text === "" ? 0 : text.split("\n").length;
}

export function isLargeDiff(oldText: string, newText: string): boolean {
    return Math.max(countLines(oldText), countLines(newText)) > LARGE_DIFF_LINES;
}

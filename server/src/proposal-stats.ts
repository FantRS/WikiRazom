/**
 * Size of a proposal's change ("+N −M"). Counted once, when the proposal is written, and stored in two columns, so the
 * list shows the numbers without diffing anything. Blank lines are not counted: they carry no content to review.
 */
import type { DiffLine } from "./contract.js";
import { lineDiffAsync } from "./text-ops.js";

export interface LineCounts {
    added: number;
    removed: number;
}

const withFinalBreak = (text: string): string => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

/**
 * The line diff of a proposal's change: the one the proposal screen lists and the one the stored counts are made of, so
 * the numbers never differ between the list and the screen. Stored texts have no final line break, so appending a
 * paragraph would also rewrite the old last line (+2 -1); both sides end with a break here, which makes it one added line.
 * Null when the library gave up on a large text.
 */
export function proposalLines(base: string, proposed: string): Promise<DiffLine[] | null> {
    return lineDiffAsync(withFinalBreak(base), withFinalBreak(proposed));
}

/** Added and removed lines of a finished line diff, blank lines left out. */
export function countDiffLines(diff: DiffLine[]): LineCounts {
    let added = 0;
    let removed = 0;
    for (const line of diff) {
        if (line.text.trim() === "") continue;
        if (line.op === "add") added += 1;
        else if (line.op === "del") removed += 1;
    }
    return { added, removed };
}

/**
 * Changed lines from `base` to `proposed`, by the same line diff the proposal screen uses, with the same size limits:
 * a large text is diffed on the worker pool, and a diff the library gives up on gives null. A new page passes an empty
 * base, so every line of it counts as added. A failure gives null as well: counting must never fail the write that
 * asked for it.
 */
export async function countChangedLines(base: string, proposed: string): Promise<LineCounts | null> {
    try {
        const diff = await proposalLines(base, proposed);
        return diff === null ? null : countDiffLines(diff);
    } catch (err) {
        console.warn(`[proposal-stats] підрахунок зміни не вдався, значення буде порожнім: ${(err as Error).message}`);
        return null;
    }
}

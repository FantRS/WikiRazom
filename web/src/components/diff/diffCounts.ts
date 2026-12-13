import type { DiffLine } from "../../api";

/**
 * Added and removed lines of a server line diff, blank lines left out: they carry nothing to review. The same rule as
 * countDiffLines in server/src/proposal-stats.ts, which makes the stored counts of the proposal list, so the list and the
 * proposal screen show the same numbers.
 */
export function countDiffLines(diff: readonly DiffLine[]): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (const line of diff) {
        if (line.text.trim() === "") continue;
        if (line.op === "add") added += 1;
        else if (line.op === "del") removed += 1;
    }
    return { added, removed };
}

/*
 * Word, character and reading-time counts of an editor document. Pure: works on block JSON, so it is testable.
 * Only text counts: charts, key indicators (kpi), diagrams and formulas contribute no words, their titles and labels are not read.
 */

interface StatsBlock {
    content?: unknown;
    children?: readonly StatsBlock[];
}

export interface DocumentStats {
    words: number;
    characters: number;
    /** Whole minutes at 200 words per minute, at least 1 when there is any text. */
    readingMinutes: number;
}

/** Plain text of BlockNote inline content: strings, text nodes and link nodes (whose text sits in `content`). */
export function inlineText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((node: unknown) => {
            if (typeof node === "string") return node;
            if (node && typeof node === "object") {
                const item = node as { text?: unknown; content?: unknown };
                return typeof item.text === "string" ? item.text : inlineText(item.content);
            }
            return "";
        })
        .join("");
}

function collectText(blocks: readonly StatsBlock[]): string[] {
    return blocks.flatMap((block) => [inlineText(block.content), ...collectText(block.children ?? [])]);
}

export function documentStats(blocks: readonly StatsBlock[]): DocumentStats {
    const parts = collectText(blocks);
    const words = parts.join(" ").split(/\s+/).filter((word) => word.length > 0).length;
    const characters = parts.reduce((total, part) => total + part.length, 0);
    return {
        words,
        characters,
        readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / 200)),
    };
}

/** Whether two counts hold the same numbers, so an unchanged count keeps the state (and the render) it already has. */
export function sameStats(a: DocumentStats, b: DocumentStats): boolean {
    return a.words === b.words && a.characters === b.characters && a.readingMinutes === b.readingMinutes;
}

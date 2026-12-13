/** Characters that separate a page title from the text after it, as in "Демо: текст" or "Демо — текст". */
const SEPARATOR = /^[\s:.,;!?—–\-·|]+/u;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An excerpt without the page title it starts with. `cut` counts the characters removed from the start of the original
 * excerpt, so highlight ranges can be moved with the text (see shiftRanges).
 * Case and whitespace are ignored. The title must end at a word boundary, so "Демо" does not strip "Демонстрація".
 */
export function cutTitlePrefix(excerpt: string, title: string): { text: string; cut: number } {
    const lead = excerpt.length - excerpt.trimStart().length;
    const text = excerpt.trim();
    const words = title.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || text.length === 0) return { text, cut: lead };
    const pattern = new RegExp(`^${words.map(escapeRegExp).join("\\s+")}(?=$|[\\s:.,;!?—–\\-·|])`, "iu");
    const match = pattern.exec(text);
    if (!match) return { text, cut: lead };
    const rest = text.slice(match[0].length);
    const separator = SEPARATOR.exec(rest)?.[0].length ?? 0;
    return { text: rest.slice(separator).trim(), cut: lead + match[0].length + separator };
}

/** The excerpt without its leading copy of the page title (see cutTitlePrefix). */
export function stripTitlePrefix(excerpt: string, title: string): string {
    return cutTitlePrefix(excerpt, title).text;
}

/**
 * Highlight ranges [start, end) moved to the text left after a cut from the start. Ranges inside the cut are dropped,
 * and the rest are clipped to the new length.
 */
export function shiftRanges(ranges: readonly [number, number][], cut: number, length: number): [number, number][] {
    return ranges
        .map(([start, end]): [number, number] => [Math.max(0, start - cut), Math.min(length, end - cut)])
        .filter(([start, end]) => end > start);
}

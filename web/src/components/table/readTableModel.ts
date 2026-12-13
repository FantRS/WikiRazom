/*
 * Model of a table opened from a page in read mode: the header names, the body rows as text, and the kind of each
 * column, which decides how a sort compares its cells. Pure (no DOM, no React), so the rules are tested without a browser.
 */

export type ColumnKind = "number" | "date" | "text";

export interface ReadTable {
    headers: string[];
    rows: string[][];
    kinds: ColumnKind[];
}

/** A table with at least this many rows gets the "Розгорнути" control. Smaller tables keep only copy and CSV. */
export const TABLE_EXPAND_MIN_ROWS = 5;
/** A table in the expanded view gets a search field from this many rows on. */
export const TABLE_SEARCH_MIN_ROWS = 8;
/** A table taller than this in read mode keeps its header visible while the body scrolls. */
export const TABLE_STICKY_MIN_ROWS = 12;

/** Ukrainian collation, numeric-aware: "2" comes before "10". */
const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });

/**
 * A number as a spreadsheet writes it in Ukrainian or English: "1 234,5", "12,5%", "−3". Null for anything else.
 * A decimal comma counts only when the text has no decimal point, so "1.234,5" is text rather than a guess.
 */
export function parseNumberText(text: string): number | null {
    const normalized = text
        .trim()
        .replace(/[\s  ]/g, "")
        .replace(/%$/, "")
        .replace("−", "-");
    if (normalized === "") return null;
    const value = normalized.includes(".") ? normalized : normalized.replace(",", ".");
    if (!/^[+-]?\d+(\.\d+)?$/.test(value)) return null;
    return Number(value);
}

const DATE_DOTTED = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const DATE_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date as dd.mm.yyyy or yyyy-mm-dd, as a UTC timestamp. Null for anything else or an impossible date. */
export function parseDateText(text: string): number | null {
    const value = text.trim();
    const dotted = DATE_DOTTED.exec(value);
    const iso = dotted ? null : DATE_ISO.exec(value);
    if (!dotted && !iso) return null;
    const day = Number(dotted ? dotted[1] : iso![3]);
    const month = Number(dotted ? dotted[2] : iso![2]);
    const year = Number(dotted ? dotted[3] : iso![1]);
    const time = Date.UTC(year, month - 1, day);
    const date = new Date(time);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return time;
}

/** The dash marks that stand for an empty cell, in the forms the spreadsheets and the editors write them. */
const EMPTY_MARKS: ReadonlySet<string> = new Set(["-", "—", "–"]);

/** An empty cell: blank, or one of the dash marks. Such a cell sorts last and does not make its column text. */
export function isEmptyCell(text: string): boolean {
    const value = text.trim();
    return value === "" || EMPTY_MARKS.has(value);
}

/** Kind of a column: number or date when every filled cell is one, otherwise text. A column with no filled cell is text. */
export function columnKind(cells: readonly string[]): ColumnKind {
    const filled = cells.filter((cell) => !isEmptyCell(cell));
    if (filled.length === 0) return "text";
    if (filled.every((cell) => parseNumberText(cell) !== null)) return "number";
    if (filled.every((cell) => parseDateText(cell) !== null)) return "date";
    return "text";
}

/**
 * Ascending order of two filled cells of one column kind. Empty cells never reach this function: the table sorts them
 * last in both directions. The result is reversed for a descending sort by the table itself.
 */
export function compareCells(kind: ColumnKind, a: string, b: string): number {
    if (kind === "number") return (parseNumberText(a) ?? 0) - (parseNumberText(b) ?? 0);
    if (kind === "date") return (parseDateText(a) ?? 0) - (parseDateText(b) ?? 0);
    return collator.compare(a, b);
}

/**
 * The table as the modal shows it. The first `headerCount` rows are headers: the last of them names the columns.
 * Without a header row the columns are called «Колонка 1», «Колонка 2» and so on. Rows are padded to one width.
 */
export function buildReadTable(matrix: readonly (readonly string[])[], headerCount: number): ReadTable {
    const width = Math.max(1, ...matrix.map((row) => row.length));
    const padded = matrix.map((row) => Array.from({ length: width }, (_, column) => (row[column] ?? "").trim()));
    const headerRow = headerCount > 0 ? padded[headerCount - 1] : undefined;
    const headers = Array.from({ length: width }, (_, column) => headerRow?.[column] || `Колонка ${column + 1}`);
    const rows = padded.slice(headerCount);
    const kinds = headers.map((_, column) => columnKind(rows.map((row) => row[column])));
    return { headers, rows, kinds };
}

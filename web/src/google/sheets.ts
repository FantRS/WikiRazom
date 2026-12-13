/*
 * Sheets to editor content: a Markdown table, a chart spec, and the range syntax. Pure apart from the imports of the chart
 * spec, so the conversion is the same everywhere it runs.
 */
import { CHART_MAX_POINTS, CHART_MAX_SERIES, type ChartSeries, type ChartSpec } from "../editor/chartSpec";

/** Rows the preview shows before the table is inserted. */
export const PREVIEW_ROWS = 20;

/** An A1 range or a column span: "A1", "A1:F50", "B:D", "$A$1:$C$9". */
export const A1_RANGE = /^\$?[A-Za-z]{1,3}\$?\d*(:\$?[A-Za-z]{1,3}\$?\d*)?$/;

/** Every row as long as the widest one; a missing cell is empty. */
export function normalizeMatrix(values: string[][]): string[][] {
    const width = values.reduce((max, row) => Math.max(max, row.length), 0);
    return values.map((row) => Array.from({ length: width }, (_, column) => row[column] ?? ""));
}

/** The range to read: the tab with the optional A1 part, quoted for names with spaces or quotes. */
export function sheetRange(tab: string, range: string): string {
    const quoted = `'${tab.replace(/'/g, "''")}'`;
    const part = range.trim();
    return part ? `${quoted}!${part}` : quoted;
}

function cellText(value: string): string {
    return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

/** A GitHub-style table: the first row is the header; an empty header cell gets a numbered name. */
export function markdownTable(values: string[][]): string {
    const rows = normalizeMatrix(values);
    if (rows.length === 0 || rows[0].length === 0) return "";
    const header = rows[0].map((cell, column) => cellText(cell) || `Колонка ${column + 1}`);
    const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
    return [line(header), line(header.map(() => "---")), ...rows.slice(1).map((row) => line(row.map(cellText)))].join("\n");
}

/**
 * A number as the sheet displays it: "1 234,5", "1,234.5", "12%" and "$12" all read. Ambiguous groups ("1.234") follow the
 * Ukrainian reading (thousands), which is how the displayed values of Ukrainian sheets look.
 */
export function parseNumber(raw: string): number | null {
    let value = raw.replace(/[\s  %$€£₴]/g, "");
    if (!value) return null;
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) value = value.replace(/,/g, "");
    else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(value)) value = value.replace(/\./g, "").replace(",", ".");
    else value = value.replace(",", ".");
    if (!/^-?\d+(\.\d+)?$/.test(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

/**
 * A bar chart of a table: the first column names the categories, every other column with a number is a series.
 * Null when there is no series to draw.
 */
export function chartFromMatrix(values: string[][]): ChartSpec | null {
    const rows = normalizeMatrix(values);
    if (rows.length < 2 || rows[0].length < 2) return null;
    const header = rows[0];
    const body = rows.slice(1, 1 + CHART_MAX_POINTS);
    const labels = body.map((row, index) => row[0].trim() || `Рядок ${index + 1}`);

    const series: ChartSeries[] = [];
    for (let column = 1; column < header.length && series.length < CHART_MAX_SERIES; column++) {
        const numbers = body.map((row) => parseNumber(row[column] ?? ""));
        if (numbers.every((value) => value === null)) continue;
        series.push({ name: header[column].trim() || `Ряд ${column}`, values: numbers });
    }
    if (series.length === 0) return null;
    return { type: "bar", labels, series };
}

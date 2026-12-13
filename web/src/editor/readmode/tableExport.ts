/**
 * Exports of a read-mode table: TSV for pasting into Excel or Google Sheets, and CSV as a file. Both keep the rows in
 * the order they are shown. The CSV is built the same way as the expanded view's export (components/table/csv.ts), so
 * one table gives the same file in both places.
 */
import { buildCsv, guardFormula } from "../../components/table/csv";
import { buildReadTable } from "../../components/table/readTableModel";
import { leadingHeaderRows, tableMatrix } from "./tables";

/** Tab-separated text: a row per line, cells split by tabs. */
export function toTsv(table: HTMLTableElement): string {
    return tableMatrix(table)
        .map((row) => row.map(guardFormula).join("\t"))
        .join("\n");
}

/**
 * CSV of a table: its header row and body rows, with the header names the expanded view gives (a column without a
 * header is called «Колонка N»). Rows are in the order they are shown now. A table with more than one header row keeps the
 * earlier ones as rows above the body, so no cell of the table is lost from the file.
 */
export function toCsv(table: HTMLTableElement): string {
    const matrix = tableMatrix(table);
    const headerCount = leadingHeaderRows(table);
    const model = buildReadTable(matrix, headerCount);
    const earlier = matrix.slice(0, Math.max(0, headerCount - 1)).map((row) => model.headers.map((_, column) => row[column] ?? ""));
    return buildCsv(model.headers, [...earlier, ...model.rows]);
}

/** Copies text to the clipboard. Where the Clipboard API is refused (a page without a secure context), a hidden field does it. */
export async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        return;
    } catch {
        // The fallback below runs instead.
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (!copied) throw new Error("Браузер не дозволив копіювання");
}

/** File name of a table export: the page title without the characters file systems refuse, and the table's number. */
export function exportFileName(pageTitle: string | undefined, tableNumber: number): string {
    const base = (pageTitle ?? "")
        .replace(/[\\/:*?"<>|]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
    return base ? `${base}, таблиця ${tableNumber}.csv` : `Таблиця ${tableNumber}.csv`;
}

/*
 * Plain text that is a table: tab-separated lines, as spreadsheets copy them when no HTML comes with the clipboard.
 * Pure: the text is parsed here, and the table markup is built from the rows.
 */
import { serializeNodes } from "./dom.js";
import { buildTable } from "./tables.js";

/**
 * Rows of tab-separated text, or null when the text is not a table: at least two non-blank rows, all with the same number
 * of cells (two or more), and no column that is empty in every row. A quoted cell may hold line breaks and doubled quotes,
 * as spreadsheets write them.
 */
export function parseTsv(text: string): string[][] | null {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;

    for (let index = 0; index < text.length; index++) {
        const char = text.charAt(index);
        if (quoted) {
            if (char !== '"') {
                field += char;
            } else if (text.charAt(index + 1) === '"') {
                field += '"';
                index++;
            } else {
                quoted = false;
            }
        } else if (char === '"' && field === "") {
            quoted = true;
        } else if (char === "\t") {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text.charAt(index + 1) === "\n") index++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else {
            field += char;
        }
    }
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }

    const filled = rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
    if (filled.length < 2) return null;
    // Spreadsheets write every row with the same number of cells. Indented code has tabs at the start of its lines
    // only, so its first column is empty and it is not a table.
    const width = filled[0].length;
    if (width < 2 || !filled.every((cells) => cells.length === width)) return null;
    for (let column = 0; column < width; column++) {
        if (filled.every((cells) => cells[column].trim() === "")) return null;
    }
    return filled;
}

/** Table markup of the rows (the first row is the header), ready for the editor's paste. */
export function tsvPasteHtml(rows: readonly (readonly string[])[]): string {
    const doc = new DOMParser().parseFromString("<body></body>", "text/html");
    doc.body.appendChild(buildTable(doc, rows));
    return serializeNodes(doc.body);
}

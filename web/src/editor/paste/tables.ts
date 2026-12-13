/*
 * Tables of pasted content: a rectangular grid with a header row, the text of each cell, and the chart that a table can
 * become. Pure apart from the DOM it is given (elements of a parsed document).
 */
import { CHART_MAX_POINTS, CHART_MAX_SERIES, type ChartSeries, type ChartSpec, type ChartType } from "../chartSpec.js";
import { contentNodes, hasVisibleContent, plainText } from "./dom.js";

/** Largest colspan / rowspan the grid honours; a larger value is clamped, so a malformed table stays cheap. */
const MAX_SPAN = 100;

/** Rows of a table element, in order, including those in thead, tbody and tfoot. */
export function collectRows(table: Element): Element[] {
    const rows: Element[] = [];
    for (const child of Array.from(table.children)) {
        if (child.tagName === "TR") {
            rows.push(child);
        } else if (child.tagName === "THEAD" || child.tagName === "TBODY" || child.tagName === "TFOOT") {
            for (const row of Array.from(child.children)) if (row.tagName === "TR") rows.push(row);
        }
    }
    return rows;
}

function spanOf(value: string | null): number {
    const number = Number.parseInt(value ?? "1", 10);
    if (!Number.isFinite(number) || number < 1) return 1;
    return Math.min(number, MAX_SPAN);
}

function removeImages(element: Element): void {
    for (const image of Array.from(element.getElementsByTagName("img"))) image.remove();
}

interface GridCell {
    nodes: Node[];
}

/**
 * Rebuilds a table as a rectangular grid. Merged cells keep their content in the top-left position and leave the covered
 * positions empty, so no text is repeated. The first row becomes the header row. Trailing empty rows and columns are
 * dropped. The table element is replaced in place; a table without any content is removed.
 */
export function expandTable(table: Element): void {
    const doc = table.ownerDocument;
    const rows = collectRows(table);
    // undefined: free position; null: covered by a merged cell; GridCell: the content of the position.
    const grid: (GridCell | null | undefined)[][] = rows.map(() => []);

    for (let row = 0; row < rows.length; row++) {
        let column = 0;
        for (const cell of Array.from(rows[row].children)) {
            if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
            while (grid[row][column] !== undefined) column++;
            const colspan = spanOf(cell.getAttribute("colspan"));
            const rowspan = spanOf(cell.getAttribute("rowspan"));
            removeImages(cell);
            grid[row][column] = { nodes: contentNodes(cell) };
            for (let dr = 0; dr < rowspan && row + dr < rows.length; dr++) {
                for (let dc = 0; dc < colspan; dc++) {
                    if (dr === 0 && dc === 0) continue;
                    if (grid[row + dr][column + dc] === undefined) grid[row + dr][column + dc] = null;
                }
            }
            column += colspan;
        }
    }

    const at = (row: number, column: number): GridCell | null => grid[row][column] ?? null;
    const isEmpty = (cell: GridCell | null) => !cell || !hasVisibleContent(cell.nodes);

    let columns = 0;
    for (let row = 0; row < rows.length; row++) {
        for (let column = 0; column < grid[row].length; column++) {
            if (!isEmpty(at(row, column))) columns = Math.max(columns, column + 1);
        }
    }
    let lastRow = rows.length;
    while (lastRow > 0 && Array.from({ length: columns }, (_, column) => at(lastRow - 1, column)).every(isEmpty)) lastRow--;

    if (lastRow === 0 || columns === 0) {
        table.remove();
        return;
    }

    const out = doc.createElement("table");
    const body = doc.createElement("tbody");
    out.appendChild(body);
    for (let row = 0; row < lastRow; row++) {
        const tr = doc.createElement("tr");
        for (let column = 0; column < columns; column++) {
            const cell = doc.createElement(row === 0 ? "th" : "td");
            const source = at(row, column);
            if (source) cell.append(...source.nodes);
            tr.appendChild(cell);
        }
        body.appendChild(tr);
    }
    table.replaceWith(out);
}

/** Text of a cell: one line per line break, inner spaces collapsed. */
export function cellText(cell: Element): string {
    return plainText(cell)
        .split("\n")
        .map((line) => line.replace(/[\s ]+/g, " ").trim())
        .filter((line) => line !== "")
        .join("\n");
}

/** Text of every cell of a table, row by row. */
export function tableMatrix(table: Element): string[][] {
    return collectRows(table).map((row) =>
        Array.from(row.children)
            .filter((cell) => cell.tagName === "TD" || cell.tagName === "TH")
            .map((cell) => cellText(cell)),
    );
}

/**
 * Number from the text a cell displays: spaces inside the number, a decimal comma or dot, thousands groups, a currency
 * sign, a percent sign, accounting brackets for negatives. Returns null for an empty cell or a dash, undefined when the
 * text is not a number.
 */
export function parseDisplayedNumber(raw: string): number | null | undefined {
    let text = raw
        .replace(/[\s  ]+/g, "")
        .replace(/[−–—]/g, "-")
        .replace(/[₴$€£¥%]/g, "");
    if (text === "" || /^-+$/.test(text)) return null;

    let sign = 1;
    const parenthesised = /^\((.+)\)$/.exec(text);
    if (parenthesised) {
        sign = -1;
        text = parenthesised[1];
    }
    if (text.startsWith("-")) {
        sign = -sign;
        text = text.slice(1);
    }

    let digits: string;
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) digits = text.replace(/,/g, "");
    else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) digits = text.replace(/\./g, "").replace(",", ".");
    else if (/^\d+,\d+$/.test(text)) digits = text.replace(",", ".");
    else if (/^\d+(\.\d+)?$/.test(text)) digits = text;
    else return undefined;

    const value = sign * Number(digits);
    if (!Number.isFinite(value)) return undefined;
    return value === 0 ? 0 : value;
}

const DATE_LABEL = /^(\d{4}|\d{1,2}[./-]\d{1,2}([./-]\d{2,4})?)$/;

/**
 * Chart of a table, or null when the table has no numeric columns. The first column gives the labels (an empty label
 * repeats the one above, the way a merged cell reads); every other column where at least half of the filled cells are
 * numbers becomes a series, named after the header cell. Labels that are all dates or years make a line chart.
 */
export function matrixToChartSpec(matrix: readonly (readonly string[])[]): ChartSpec | null {
    if (matrix.length < 2) return null;
    const [header, ...body] = matrix;
    const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
    if (width < 2) return null;

    const rows = body.filter((row) => row.some((cell) => cell.trim() !== ""));
    if (rows.length === 0 || rows.length > CHART_MAX_POINTS) return null;

    const series: ChartSeries[] = [];
    for (let column = 1; column < width; column++) {
        const parsed = rows.map((row) => parseDisplayedNumber(row[column] ?? ""));
        const filled = parsed.filter((value) => value !== null);
        const numeric = filled.filter((value): value is number => typeof value === "number");
        if (numeric.length === 0 || numeric.length * 2 <= filled.length) continue;
        const name = (header[column] ?? "").replace(/\s+/g, " ").trim();
        series.push({
            name: name || `Ряд ${column}`,
            values: parsed.map((value) => (typeof value === "number" ? value : null)),
        });
    }
    if (series.length === 0 || series.length > CHART_MAX_SERIES) return null;

    let previous = "";
    const labels = rows.map((row, index) => {
        const text = (row[0] ?? "").replace(/\s+/g, " ").trim();
        if (text) previous = text;
        return previous || String(index + 1);
    });
    const type: ChartType = labels.every((label) => DATE_LABEL.test(label)) ? "line" : "bar";

    return {
        type,
        labels,
        series,
        ...(series.length > 1 ? { legend: true } : {}),
    };
}

/** A table element with the matrix as its cells: the first row is the header. Line feeds in a cell become line breaks. */
export function buildTable(doc: Document, matrix: readonly (readonly string[])[]): HTMLTableElement {
    const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
    const table = doc.createElement("table");
    const body = doc.createElement("tbody");
    table.appendChild(body);
    matrix.forEach((row, rowIndex) => {
        const tr = doc.createElement("tr");
        for (let column = 0; column < width; column++) {
            const cell = doc.createElement(rowIndex === 0 ? "th" : "td");
            (row[column] ?? "").split(/\r?\n/).forEach((line, lineIndex) => {
                if (lineIndex > 0) cell.appendChild(doc.createElement("br"));
                if (line) cell.appendChild(doc.createTextNode(line));
            });
            tr.appendChild(cell);
        }
        body.appendChild(tr);
    });
    return table;
}

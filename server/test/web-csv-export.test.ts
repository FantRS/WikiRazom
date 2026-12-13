// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCsv, csvField, downloadCsv, guardFormula } from "../../web/src/components/table/csv.js";
import { buildReadTable } from "../../web/src/components/table/readTableModel.js";
import { toCsv, toTsv } from "../../web/src/editor/readmode/tableExport.js";

// One rule against formulas for every export: a text that a spreadsheet would run gets an apostrophe, a signed number does not.
describe("guardFormula: the apostrophe goes only in front of a formula", () => {
    it.each([
        ["+12 %", "+12 %"],
        ["-3 %", "-3 %"],
        ["-10", "-10"],
        ["-", "-"],
        ["=SUM(A1)", "'=SUM(A1)"],
        ["@x", "'@x"],
        ["+cmd|' /C calc'!A0", "'+cmd|' /C calc'!A0"],
    ])("%j is written as %j", (input, output) => {
        expect(guardFormula(input)).toBe(output);
    });

    it("csvField quotes a guarded text that has a separator", () => {
        expect(csvField("=A;B")).toBe(`"'=A;B"`);
        expect(csvField("-3 %")).toBe("-3 %");
    });
});

function tableOf(rows: string): HTMLTableElement {
    const host = document.createElement("div");
    host.innerHTML = `<table>${rows}</table>`;
    return host.querySelector("table") as HTMLTableElement;
}

const PAGE = [
    "<tr><th>Стаття</th><th>Зміна</th><th>Сума</th></tr>",
    "<tr><td>Доходи</td><td>+12 %</td><td>1 200</td></tr>",
    "<tr><td>Витрати</td><td>-3 %</td><td>-</td></tr>",
    "<tr><td>Податки</td><td>=SUM(A1)</td><td>-10</td></tr>",
].join("");

describe("toCsv and toTsv: one table, one file", () => {
    it("the CSV has a BOM, semicolons, CRLF, and the guard only where a formula starts", () => {
        expect(toCsv(tableOf(PAGE))).toBe(
            "﻿Стаття;Зміна;Сума\r\nДоходи;+12 %;1 200\r\nВитрати;-3 %;-\r\nПодатки;'=SUM(A1);-10",
        );
    });

    it("the CSV is the file the expanded view builds from the same table", () => {
        const matrix = [
            ["Стаття", "Зміна", "Сума"],
            ["Доходи", "+12 %", "1 200"],
            ["Витрати", "-3 %", "-"],
            ["Податки", "=SUM(A1)", "-10"],
        ];
        const modal = buildReadTable(matrix, 1);
        expect(toCsv(tableOf(PAGE))).toBe(buildCsv(modal.headers, modal.rows));
    });

    it("a table with two header rows keeps the first as a row above the body", () => {
        const csv = toCsv(tableOf("<tr><th>Група</th><th></th></tr><tr><th>Назва</th><th>Сума</th></tr><tr><td>а</td><td>1</td></tr>"));
        expect(csv).toBe("\uFEFFНазва;Сума\r\nГрупа;\r\nа;1");
    });

    it("a table without a header row gets the column names of the expanded view", () => {
        expect(toCsv(tableOf("<tr><td>а</td><td>1</td></tr>"))).toBe("﻿Колонка 1;Колонка 2\r\nа;1");
    });

    it("the TSV keeps every row and the same guard, without quotes", () => {
        expect(toTsv(tableOf(PAGE))).toBe("Стаття\tЗміна\tСума\nДоходи\t+12 %\t1 200\nВитрати\t-3 %\t-\nПодатки\t'=SUM(A1)\t-10");
    });
});

describe("downloadCsv: the file URL lives long enough for the download to start", () => {
    const createUrl = URL.createObjectURL;
    const revokeUrl = URL.revokeObjectURL;

    afterEach(() => {
        URL.createObjectURL = createUrl;
        URL.revokeObjectURL = revokeUrl;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("releases the object URL after 10 seconds, not at once", () => {
        vi.useFakeTimers();
        const revoke = vi.fn();
        URL.createObjectURL = vi.fn(() => "blob:csv");
        URL.revokeObjectURL = revoke;
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

        downloadCsv("таблиця.csv", "a;b");
        vi.advanceTimersByTime(9_999);
        expect(revoke).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(revoke).toHaveBeenCalledWith("blob:csv");
    });
});

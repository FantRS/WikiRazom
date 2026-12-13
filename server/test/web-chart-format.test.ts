// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { formatCompactNumber } from "../../web/src/editor/charts/format.js";
import { chartCsv, chartFileBase, chartTable, ellipsize, svgBlob, svgMarkup, wrapText } from "../../web/src/editor/charts/chartExport.js";
import { formatValue } from "../../web/src/editor/charts/chartModel.js";
import type { ChartSpec } from "../../web/src/editor/chartSpec.js";

// Expected: the axis label of 12 500 read "12500" or "12 500" in the old tick format. Actual: the compact form with a unit word.
describe("formatCompactNumber: axis labels in the shortest Ukrainian form", () => {
    it.each([
        [-12500, "-12,5 тис."],
        [-0.5, "-0,5"],
        [0, "0"],
        [-0.001, "0"],
        [0.125, "0,13"],
        [12.5, "12,5"],
        [999, "999"],
        [999.996, "1 тис."],
        [1000, "1 тис."],
        [1500, "1,5 тис."],
        [12500, "12,5 тис."],
        [120500, "121 тис."],
        [999999, "1 млн"],
        [1000000, "1 млн"],
        [1200000, "1,2 млн"],
        [3400000000, "3,4 млрд"],
        [2.5e12, "2 500 млрд"],
        [1e15, "1 000 000 млрд"],
    ])("%s is %s", (value, text) => {
        expect(formatCompactNumber(value)).toBe(text);
    });

    it.each([NaN, Infinity, -Infinity])("%s is a dash, as in formatNumber", (value) => {
        expect(formatCompactNumber(value)).toBe("—");
    });
});

describe("formatValue: tooltips keep the full number with group separators and the unit", () => {
    it("writes 12 500,5 with a unit", () => {
        expect(formatValue(12500.5, "тис. грн")).toBe("12 500,5 тис. грн");
    });

    it("says no data for an empty cell", () => {
        expect(formatValue(null)).toBe("немає даних");
    });
});

const composite: ChartSpec = {
    type: "composite",
    title: "Продажі",
    labels: ["Січень", "Лютий", "=Бе"],
    series: [
        { name: "Продажі", values: [120.5, null, -3], type: "bar", unit: "тис. грн" },
        { name: "План; нова", values: [100, 110, 120], type: "line" },
    ],
};

describe("chartCsv: the chart data as the admin tables export it", () => {
    it("writes a BOM, semicolons, CRLF, comma decimals, and quotes only what needs it", () => {
        expect(chartCsv(composite)).toBe(
            "﻿Категорія;Продажі (тис. грн);\"План; нова\"\r\nСічень;120,5;100\r\nЛютий;;110\r\n'=Бе;-3;120",
        );
    });

    it("keeps negative numbers as numbers, and guards only text against formulas", () => {
        const rows = chartCsv({ type: "bar", labels: ["-5", "=SUM(A1)"], series: [{ name: "Δ", values: [-2.5, 4] }] }).split("\r\n");
        // A label that is a signed number is data, so it is not guarded; the formula "=SUM(A1)" is.
        expect(rows[1]).toBe("-5;-2,5");
        expect(rows[2]).toBe("'=SUM(A1);4");
    });

    it("escapes quotes and line breaks inside a cell", () => {
        const csv = chartCsv({ type: "bar", labels: ['Він сказав "так"\nтеперь'], series: [{ name: "Ряд", values: [1] }] });
        expect(csv.endsWith('"Він сказав ""так""\nтеперь";1')).toBe(true);
    });

    it("names the first column by the chart type", () => {
        expect(chartTable({ type: "pie", labels: ["A"], series: [{ name: "Частка", values: [1] }] }).headers).toEqual(["Сегмент", "Частка"]);
    });
});

describe("chartFileBase: a file name from the title", () => {
    it("drops characters that file systems refuse", () => {
        expect(chartFileBase({ ...composite, title: "Продажі: 2026/Q1?" })).toBe("Продажі 2026 Q1");
    });

    it("falls back to the chart type without a title", () => {
        expect(chartFileBase({ type: "pie", labels: ["A"], series: [{ name: "Частка", values: [1] }] })).toBe("Кругова");
    });

    it("falls back to a generic name when nothing is left", () => {
        expect(chartFileBase({ ...composite, title: ":::" })).toBe("графік");
    });
});

describe("svgMarkup: the standalone image of a rendered chart", () => {
    it("is well-formed SVG with its size, the copied styles and the text", () => {
        const host = document.createElement("div");
        host.innerHTML =
            '<svg viewBox="0 0 100 50"><rect x="0" y="0" width="10" height="10" style="fill: #123456"></rect><text x="5" y="20">Тест & "лапки"</text></svg>';
        document.body.appendChild(host);
        const svg = host.querySelector("svg") as SVGSVGElement;

        const markup = svgMarkup(svg, 100, 50);
        const doc = new DOMParser().parseFromString(markup, "image/svg+xml");

        expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
        expect(doc.documentElement.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
        expect(doc.documentElement.getAttribute("width")).toBe("100");
        expect(doc.documentElement.getAttribute("height")).toBe("50");
        expect(doc.getElementsByTagName("rect")[0].getAttribute("style")).toMatch(/fill:/);
        expect(doc.getElementsByTagName("text")[0].textContent).toBe('Тест & "лапки"');
        host.remove();
    });

    it("is carried as an SVG file in memory that reads back as the same markup", async () => {
        const markup = '<svg xmlns="http://www.w3.org/2000/svg"><text>так 100%</text></svg>';
        const blob = svgBlob(markup);
        expect(blob.type).toBe("image/svg+xml;charset=utf-8");
        expect(await blob.text()).toBe(markup);
    });
});

// A fake measure for the PNG text: every character is 7 px wide, so the expected lines can be counted by hand.
const seven = (value: string) => value.length * 7;

// Expected: a 110-character title stayed one line, cut at the canvas edge. Actual: the title is wrapped and cut with an ellipsis.
describe("wrapText and ellipsize: a PNG title wraps by words and is cut with an ellipsis", () => {
    it("a title that fits stays on one line", () => {
        expect(wrapText("Коротка назва", 500, 2, seven)).toEqual(["Коротка назва"]);
    });

    it("wraps at word boundaries, and the last line takes the rest with an ellipsis", () => {
        // 140 px is 20 characters: "Продажі за перший" and "квартал 2026 року по" fit; the rest of the text is cut.
        expect(wrapText("Продажі за перший квартал 2026 року по регіонах", 140, 2, seven)).toEqual([
            "Продажі за перший",
            "квартал 2026 року п…",
        ]);
    });

    it("a single word wider than the line is cut with an ellipsis", () => {
        expect(wrapText("abcdefghijklmnopqrstuvwxyz", 70, 2, seven)).toEqual(["abcdefghi…"]);
    });

    it("with one line allowed, the whole text is cut into it", () => {
        expect(wrapText("one two three four", 60, 1, seven)).toEqual(["one two…"]);
    });

    it("ellipsize keeps a text that fits and cuts the rest", () => {
        expect(ellipsize("abc", 100, seven)).toBe("abc");
        expect(ellipsize("abcdefghijk", 35, seven)).toBe("abcd…");
    });
});

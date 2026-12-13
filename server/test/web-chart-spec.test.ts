import { describe, expect, it } from "vitest";
import { CHART_TYPE_LABELS, CHART_TYPE_NAMES, CHART_TYPES, describeChartSpec, type ChartSpec } from "../../web/src/editor/chartSpec.js";

const labels = (count: number) => Array.from({ length: count }, (_, index) => `L${index + 1}`);
const values = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
const series = (name: string, count: number) => ({ name, values: values(count) });

/** The summary without the chart kind: "3 сегменти, ряд «Частка»". */
const tail = (spec: ChartSpec) => describeChartSpec(spec).replace(/^[^:]*: /, "");

// Expected: "1 сегментів" was announced for one segment. Actual: the genitive plural was used for every count.
describe("describeChartSpec: counts take the Ukrainian plural form", () => {
    it.each([
        [0, "0 сегментів"],
        [1, "1 сегмент"],
        [2, "2 сегменти"],
        [4, "4 сегменти"],
        [5, "5 сегментів"],
        [11, "11 сегментів"],
        [21, "21 сегмент"],
        [22, "22 сегменти"],
    ])("pie with %i segments", (count, noun) => {
        expect(tail({ type: "pie", labels: labels(count), series: [series("Частка", count)] })).toBe(`${noun}, ряд «Частка»`);
    });

    it.each([
        [1, "1 етап"],
        [3, "3 етапи"],
        [5, "5 етапів"],
        [12, "12 етапів"],
        [21, "21 етап"],
    ])("funnel with %i stages", (count, noun) => {
        expect(tail({ type: "funnel", labels: labels(count), series: [series("Користувачі", count)] })).toBe(
            `${noun}, ряд «Користувачі»`,
        );
    });

    it.each([
        [1, "1 значення"],
        [2, "2 значення"],
        [5, "5 значень"],
        [11, "11 значень"],
        [21, "21 значення"],
    ])("sparkline with %i values", (count, noun) => {
        expect(tail({ type: "sparkline", labels: labels(count), series: [series("Активні", count)] })).toBe(`${noun}, ряд «Активні»`);
    });

    it.each([
        [3, "3 осі"],
        [4, "4 осі"],
        [5, "5 осей"],
        [21, "21 вісь"],
    ])("radar with %i axes", (count, noun) => {
        expect(tail({ type: "radar", labels: labels(count), series: [series("Наш", count), series("Конкуренти", count)] })).toBe(
            `${noun}, ряди: Наш, Конкуренти`,
        );
    });

    it.each([
        [1, "1 точка"],
        [2, "2 точки"],
        [5, "5 точок"],
        [24, "24 точки"],
    ])("bubble with %i points", (count, noun) => {
        expect(tail({ type: "bubble", labels: labels(count), series: [series("Конверсія", count), series("Розмір", count)] })).toBe(
            `${noun}, розмір за рядом «Розмір»`,
        );
    });

    it.each([
        [1, "1 позиція"],
        [3, "3 позиції"],
        [5, "5 позицій"],
        [101, "101 позиція"],
    ])("bar with %i categories", (count, noun) => {
        expect(tail({ type: "bar", labels: labels(count), series: [series("Продажі", count), series("Витрати", count)] })).toBe(
            `${noun}, ряди: Продажі, Витрати`,
        );
    });

    // Heatmap: every series is one row of the matrix and every label is one column.
    it.each([
        [1, 1, "1 ряд і 1 колонка"],
        [2, 3, "2 ряди і 3 колонки"],
        [5, 4, "5 рядів і 4 колонки"],
        [3, 5, "3 ряди і 5 колонок"],
        [12, 21, "12 рядів і 21 колонка"],
    ])("heatmap with %i series and %i labels", (seriesCount, labelCount, expected) => {
        const spec: ChartSpec = {
            type: "heatmap",
            labels: labels(labelCount),
            series: Array.from({ length: seriesCount }, (_, index) => series(`Ряд ${index + 1}`, labelCount)),
        };
        expect(tail(spec)).toBe(expected);
    });
});

describe("describeChartSpec: the series list", () => {
    const bar = (seriesCount: number) => ({
        type: "bar" as const,
        labels: labels(1),
        series: Array.from({ length: seriesCount }, (_, index) => series(["A", "B", "C", "D", "E", "F"][index] ?? "X", 1)),
    });

    it("says ряд for one series, ряди for two to four and рядів otherwise", () => {
        expect(tail(bar(1))).toBe("1 позиція, ряд: A");
        expect(tail(bar(2))).toBe("1 позиція, ряди: A, B");
        expect(tail(bar(4))).toBe("1 позиція, ряди: A, B, C, D");
        expect(tail(bar(5))).toBe("1 позиція, рядів: A, B, C, D, E");
    });

    it("says there are no series when the spec has none", () => {
        expect(tail(bar(0))).toBe("1 позиція, рядів: немає");
    });
});

describe("describeChartSpec: full sentence", () => {
    it("keeps the chart kind and title and uses the plural forms", () => {
        expect(
            describeChartSpec({
                type: "pie",
                title: "Частка",
                labels: ["Продукт A"],
                series: [{ name: "Частка", values: [100] }],
            }),
        ).toBe("кругова діаграма «Частка»: 1 сегмент, ряд «Частка»");
    });

    it("describes a bar chart without a title", () => {
        expect(
            describeChartSpec({
                type: "bar",
                labels: ["Січень", "Лютий", "Березень"],
                series: [
                    { name: "Продажі", values: [1, 2, 3] },
                    { name: "Витрати", values: [1, 2, 3] },
                ],
            }),
        ).toBe("стовпчикова діаграма: 3 позиції, ряди: Продажі, Витрати");
    });
});

// Expected: «Теплова карта діаграма» and «Міні-графік діаграма» in the table caption and the window title.
// Actual: a type label with «діаграма» pasted after it, where the word is already a noun of its own.
describe("chart type names: «діаграма» is not added after a word that names a chart", () => {
    it.each(CHART_TYPES)("%s has a name with no «карта діаграма» or «графік діаграма»", (type) => {
        expect(CHART_TYPE_NAMES[type]).not.toMatch(/(карта|графік) діаграма/i);
        expect(CHART_TYPE_NAMES[type].trim()).not.toBe("");
    });

    it("the gallery labels are plain words, with no «діаграма» in them", () => {
        for (const type of CHART_TYPES) expect(CHART_TYPE_LABELS[type]).not.toMatch(/діаграма/i);
    });

    it("the summary of a heatmap and a sparkline reads as a noun phrase", () => {
        const one = [{ name: "Ряд", values: [1] }];
        const heatmap = describeChartSpec({ type: "heatmap", labels: ["A"], series: one, title: "Продажі" });
        expect(heatmap.startsWith("теплова карта «Продажі»")).toBe(true);
        const sparkline = describeChartSpec({ type: "sparkline", labels: ["A"], series: one });
        expect(sparkline.startsWith("міні-графік")).toBe(true);
        expect(`${heatmap} ${sparkline}`).not.toMatch(/карта діаграма|графік діаграма/i);
    });
});

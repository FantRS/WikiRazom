/*
 * Chart specification: the JSON body of a ```chart fence in Markdown and the `spec` prop of the chart block.
 * Pure (no React, no Mantine) so the Markdown bridge and the server tests can share it.
 *
 * How the fields are read, by type (labels = x or categories, series[].values = y or amounts):
 *   bar, line, area     labels are categories; every series is one set of values.
 *   composite           like bar/line/area, but each series has its own "type" (bar, line or area).
 *   scatter             labels are numeric x; series values are y. Non-numeric labels fall back to 1, 2, 3...
 *   bubble              labels are numeric x; series[0] is y and series[1] is the bubble size (both required).
 *   radar               labels are the axes (at least 3); every series is one polygon.
 *   pie, donut, funnel  labels are segments or stages; only series[0] is drawn.
 *   heatmap             labels are the columns; every series is one row of the matrix.
 *   sparkline           only series[0] is drawn, as a small line without axes.
 */

import { pluralUk } from "../format.js";

export const CHART_TYPES =["bar", "line", "area", "pie", "donut", "scatter", "bubble", "radar", "composite", "funnel", "heatmap", "sparkline"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** Palette names a series may use instead of a hex colour; resolved to Mantine colours by the renderer. */
export const CHART_COLOR_NAMES = ["brand", "teal", "orange", "grape", "cyan", "pink", "lime", "yellow", "green", "red", "blue", "gray"] as const;

export const CHART_SERIES_KINDS = ["bar", "line", "area"] as const;
export type ChartSeriesKind = (typeof CHART_SERIES_KINDS)[number];

export const CHART_CURVES = ["linear", "monotone", "step"] as const;
export type ChartCurve = (typeof CHART_CURVES)[number];

export const CHART_AXES = ["left", "right"] as const;
export type ChartAxis = (typeof CHART_AXES)[number];

export interface ChartSeries {
    name: string;
    values: (number | null)[];
    color?: string;
    /** Only read by the composite chart: how this series is drawn. */
    type?: ChartSeriesKind;
    /** Only read by the composite chart: the value axis the series is measured on. Default: right for a line on a far larger or smaller scale than the bars, otherwise left. */
    axis?: ChartAxis;
    /** Composite only: the unit of this series. It shows in the tooltip and on the right axis. */
    unit?: string;
}

export interface ChartReferenceLine {
    y: number;
    label?: string;
}

export interface ChartSpec {
    type: ChartType;
    title?: string;
    labels: string[];
    series: ChartSeries[];
    /** bar and area: stack the series on top of each other. */
    stacked?: boolean;
    /** bar and area: each category shows shares that add up to 100%. Takes precedence over stacked. */
    percent?: boolean;
    /** bar: bars grow from the left and the categories run down the side. */
    horizontal?: boolean;
    /** line, area and composite: shape of the lines between points. Default linear. */
    curve?: ChartCurve;
    /** Shows the numbers on the points or bars (not in stacked and percent bars). */
    showValues?: boolean;
    /** Horizontal lines at fixed values of the y axis, e.g. a plan or a limit. */
    referenceLines?: ChartReferenceLine[];
    legend?: boolean;
    unit?: string;
    yMin?: number;
    yMax?: number;
    height?: number;
}

/** The fields the editor offers for a type. Other fields are dropped on save, so a spec holds only what it uses. */
export type ChartOption =
    | "unit"
    | "yRange"
    | "stacked"
    | "percent"
    | "horizontal"
    | "curve"
    | "showValues"
    | "referenceLines"
    | "legend"
    | "height"
    | "seriesColor"
    | "seriesKind"
    | "seriesAxis";

export const CHART_TYPE_OPTIONS: Record<ChartType, readonly ChartOption[]> = {
    bar: ["unit", "yRange", "stacked", "percent", "horizontal", "showValues", "referenceLines", "legend", "seriesColor", "height"],
    line: ["unit", "yRange", "curve", "showValues", "referenceLines", "legend", "seriesColor", "height"],
    area: ["unit", "yRange", "stacked", "percent", "curve", "showValues", "referenceLines", "legend", "seriesColor", "height"],
    pie: ["unit", "showValues", "legend", "height"],
    donut: ["unit", "showValues", "legend", "height"],
    scatter: ["unit", "yRange", "referenceLines", "legend", "seriesColor", "height"],
    bubble: ["unit", "yRange", "seriesColor", "height"],
    radar: ["unit", "legend", "seriesColor", "height"],
    composite: ["unit", "yRange", "curve", "showValues", "referenceLines", "legend", "seriesKind", "seriesAxis", "seriesColor", "height"],
    funnel: ["unit", "legend", "height"],
    heatmap: ["unit", "legend", "height"],
    sparkline: ["unit", "curve", "seriesColor"],
};

export const CHART_TYPE_LABELS: Record<ChartType, string> = {
    bar: "Стовпчикова",
    line: "Лінійна",
    area: "Площинна",
    pie: "Кругова",
    donut: "Кільцева",
    scatter: "Точкова",
    bubble: "Бульбашкова",
    radar: "Радарна",
    composite: "Комбінована",
    funnel: "Воронка",
    heatmap: "Теплова карта",
    sparkline: "Міні-графік",
};

/**
 * The name of each type as a noun phrase, for captions and window titles: «Стовпчикова діаграма», «Теплова карта».
 * The labels above are gallery words; «діаграма» is never added after a word that already names a chart.
 */
export const CHART_TYPE_NAMES: Record<ChartType, string> = {
    bar: "Стовпчикова діаграма",
    line: "Лінійна діаграма",
    area: "Площинна діаграма",
    pie: "Кругова діаграма",
    donut: "Кільцева діаграма",
    scatter: "Точкова діаграма",
    bubble: "Бульбашкова діаграма",
    radar: "Радарна діаграма",
    composite: "Комбінована діаграма",
    funnel: "Воронка",
    heatmap: "Теплова карта",
    sparkline: "Міні-графік",
};

/** One line for the type gallery: what the chart is good for. */
export const CHART_TYPE_HINTS: Record<ChartType, string> = {
    bar: "Порівняння величин за категоріями",
    line: "Зміна значень у часі або послідовності",
    area: "Зміна з акцентом на обсяг",
    pie: "Частки від цілого",
    donut: "Частки з підсумком у центрі",
    scatter: "Зв'язок між двома числами",
    bubble: "Три величини: x, y і розмір",
    radar: "Профіль за кількома критеріями",
    composite: "Стовпчики і лінія разом",
    funnel: "Етапи від більшого до меншого",
    heatmap: "Інтенсивність у таблиці",
    sparkline: "Компактний тренд без осей",
};

export const CHART_HEIGHT_MIN = 160;
export const CHART_HEIGHT_MAX = 640;
export const CHART_HEIGHT_DEFAULT = 300;

/** Upper bounds that keep a pasted or hand-written spec cheap to render. */
export const CHART_MAX_SERIES = 12;
export const CHART_MAX_POINTS = 5000;
export const CHART_MAX_REFERENCE_LINES = 10;

export type ChartParseResult = { ok: true; spec: ChartSpec } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Accepts numbers, numeric strings (also with a decimal comma) and empty cells (null). */
function parseValue(value: unknown): number | null | undefined {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value === "string") {
        const normalized = value.trim().replace(/\s/g, "").replace(",", ".");
        if (normalized === "") return null;
        const number = Number(normalized);
        return Number.isFinite(number) ? number : undefined;
    }
    return undefined;
}

/** Keeps only the colour forms the renderer can draw: #hex or a palette name. Anything else is dropped. */
export function sanitizeChartColor(color: unknown): string | undefined {
    if (typeof color !== "string") return undefined;
    const value = color.trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(value)) return value;
    if ((CHART_COLOR_NAMES as readonly string[]).includes(value)) return value;
    return undefined;
}

/** Checks the rules that depend on the type. Returns a message in Ukrainian, or null when the spec is usable. */
function typeProblem(spec: ChartSpec): string | null {
    if (spec.type === "bubble" && spec.series.length < 2) return "Бульбашкова діаграма потребує два ряди: y і розмір бульбашки";
    if (spec.type === "bubble" && (spec.series[1]?.values ?? []).some((value) => value !== null && value < 0)) {
        return "Розмір бульбашки не може бути від'ємним";
    }
    if (spec.type === "radar" && spec.labels.length < 3) return "Радарна діаграма потребує щонайменше 3 осей (labels)";
    if (spec.type === "funnel" && spec.series.some((item) => item.values.some((value) => value !== null && value < 0))) {
        return "Воронка не приймає від'ємні значення";
    }
    return null;
}

/** Parses and validates a chart spec. Returns a message in Ukrainian when the source is not a usable chart. */
export function parseChartSpec(source: string): ChartParseResult {
    let raw: unknown;
    try {
        raw = JSON.parse(source);
    } catch (error) {
        return { ok: false, error: `Некоректний JSON: ${error instanceof Error ? error.message : "помилка розбору"}` };
    }
    if (!isRecord(raw)) return { ok: false, error: "Очікується JSON-об'єкт" };

    const type = raw.type;
    if (typeof type !== "string" || !(CHART_TYPES as readonly string[]).includes(type)) {
        return { ok: false, error: `Невідомий тип графіка: ${String(type)}` };
    }
    if (!Array.isArray(raw.series)) return { ok: false, error: "Поле series має бути масивом" };
    if (raw.series.length > CHART_MAX_SERIES) return { ok: false, error: `Не більше ${CHART_MAX_SERIES} рядів даних` };

    const labels = Array.isArray(raw.labels) ? raw.labels.map((label) => String(label ?? "")) : [];
    const series: ChartSeries[] = [];
    for (const [index, item] of raw.series.entries()) {
        if (!isRecord(item)) return { ok: false, error: `Ряд ${index + 1} має бути об'єктом` };
        if (!Array.isArray(item.values)) return { ok: false, error: `Ряд ${index + 1}: поле values має бути масивом` };
        const values: (number | null)[] = [];
        for (const value of item.values) {
            const parsed = parseValue(value);
            if (parsed === undefined) return { ok: false, error: `Ряд ${index + 1}: значення «${String(value)}» не є числом` };
            values.push(parsed);
        }
        if (item.type !== undefined && !(CHART_SERIES_KINDS as readonly string[]).includes(String(item.type))) {
            return { ok: false, error: `Ряд ${index + 1}: type має бути bar, line або area` };
        }
        if (item.axis !== undefined && !(CHART_AXES as readonly string[]).includes(String(item.axis))) {
            return { ok: false, error: `Ряд ${index + 1}: axis має бути left або right` };
        }
        const color = sanitizeChartColor(item.color);
        const seriesUnit = typeof item.unit === "string" && item.unit.trim() ? item.unit.trim() : undefined;
        series.push({
            name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : `Ряд ${index + 1}`,
            values,
            ...(color ? { color } : {}),
            ...(item.type !== undefined ? { type: item.type as ChartSeriesKind } : {}),
            ...(item.axis !== undefined ? { axis: item.axis as ChartAxis } : {}),
            ...(seriesUnit ? { unit: seriesUnit } : {}),
        });
    }

    const count = Math.max(labels.length, ...series.map((item) => item.values.length));
    if (count * Math.max(series.length, 1) > CHART_MAX_POINTS) {
        return { ok: false, error: `Забагато точок даних (більше ${CHART_MAX_POINTS})` };
    }
    const normalizedLabels = Array.from({ length: count }, (_, index) => labels[index] ?? String(index + 1));
    for (const item of series) {
        while (item.values.length < count) item.values.push(null);
    }

    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : undefined;
    // Keys are written in the same order as the MCP fence, so a spec reads the same wherever it came from.
    const spec: ChartSpec = {
        type: type as ChartType,
        ...(title ? { title } : {}),
        labels: normalizedLabels,
        series,
    };
    if (typeof raw.stacked === "boolean") spec.stacked = raw.stacked;
    if (typeof raw.percent === "boolean") spec.percent = raw.percent;
    if (typeof raw.horizontal === "boolean") spec.horizontal = raw.horizontal;
    if (raw.curve !== undefined) {
        if (!(CHART_CURVES as readonly string[]).includes(String(raw.curve))) {
            return { ok: false, error: "curve має бути linear, monotone або step" };
        }
        spec.curve = raw.curve as ChartCurve;
    }
    if (typeof raw.showValues === "boolean") spec.showValues = raw.showValues;
    if (raw.referenceLines !== undefined) {
        if (!Array.isArray(raw.referenceLines)) return { ok: false, error: "Поле referenceLines має бути масивом" };
        if (raw.referenceLines.length > CHART_MAX_REFERENCE_LINES) {
            return { ok: false, error: `Не більше ${CHART_MAX_REFERENCE_LINES} опорних ліній` };
        }
        const lines: ChartReferenceLine[] = [];
        for (const [index, line] of raw.referenceLines.entries()) {
            if (!isRecord(line) || typeof line.y !== "number" || !Number.isFinite(line.y)) {
                return { ok: false, error: `Опорна лінія ${index + 1}: поле y має бути числом` };
            }
            const label = typeof line.label === "string" && line.label.trim() ? line.label.trim() : undefined;
            lines.push({ y: line.y, ...(label ? { label } : {}) });
        }
        if (lines.length > 0) spec.referenceLines = lines;
    }
    if (typeof raw.legend === "boolean") spec.legend = raw.legend;
    if (typeof raw.unit === "string" && raw.unit.trim()) spec.unit = raw.unit.trim();
    if (typeof raw.yMin === "number" && Number.isFinite(raw.yMin)) spec.yMin = raw.yMin;
    if (typeof raw.yMax === "number" && Number.isFinite(raw.yMax)) spec.yMax = raw.yMax;
    if (spec.yMin !== undefined && spec.yMax !== undefined && spec.yMin >= spec.yMax) {
        return { ok: false, error: "yMin має бути меншим за yMax" };
    }
    if (typeof raw.height === "number" && Number.isFinite(raw.height)) {
        spec.height = Math.min(CHART_HEIGHT_MAX, Math.max(CHART_HEIGHT_MIN, Math.round(raw.height)));
    }
    const problem = typeProblem(spec);
    if (problem) return { ok: false, error: problem };
    return { ok: true, spec };
}

/** Pretty JSON for the editor and for new blocks. Undefined optional fields are left out by JSON.stringify. */
export function stringifyChartSpec(spec: ChartSpec): string {
    return JSON.stringify(spec, null, 2);
}

/** Sample data in Ukrainian, used when a chart is inserted from the slash menu or picked in the gallery. */
export function sampleChartSpec(type: ChartType = "bar"): ChartSpec {
    switch (type) {
        case "pie":
        case "donut":
            return {
                type,
                title: "Частка продуктів у продажах",
                labels: ["Продукт A", "Продукт B", "Продукт C", "Інше"],
                series: [{ name: "Частка", values: [45, 25, 20, 10] }],
                legend: true,
            };
        case "scatter":
            return {
                type,
                title: "Залежність витрат від обсягу",
                labels: ["2", "4", "6", "8", "10", "12"],
                series: [{ name: "Замовлення", values: [14, 19, 27, 31, 38, 44] }],
                unit: "тис. грн",
            };
        case "bubble":
            return {
                type,
                title: "Канали: витрати, конверсія і охоплення",
                labels: ["2", "4", "6", "8", "10"],
                series: [
                    { name: "Конверсія, %", values: [1.2, 1.8, 2.5, 3.1, 3.6] },
                    { name: "Охоплення, тис.", values: [8, 20, 35, 12, 44] },
                ],
                unit: "%",
            };
        case "radar":
            return {
                type,
                title: "Порівняння за критеріями",
                labels: ["Швидкість", "Якість", "Ціна", "Підтримка", "Простота"],
                series: [
                    { name: "Наш продукт", values: [8, 7, 6, 9, 7] },
                    { name: "Конкуренти", values: [6, 8, 7, 5, 6] },
                ],
                legend: true,
            };
        case "composite":
            return {
                type,
                title: "Продажі і план",
                labels: ["Січень", "Лютий", "Березень", "Квітень", "Травень"],
                series: [
                    { name: "Продажі", values: [120, 135, 128, 160, 172], type: "bar" },
                    { name: "План", values: [130, 130, 140, 150, 160], type: "line" },
                ],
                legend: true,
                unit: "тис. грн",
            };
        case "funnel":
            return {
                type,
                title: "Воронка продажів",
                labels: ["Відвідали", "Переглянули товар", "Додали в кошик", "Оформили", "Оплатили"],
                series: [{ name: "Користувачі", values: [12000, 5400, 1900, 820, 610] }],
            };
        case "heatmap":
            return {
                type,
                title: "Активність за днями і годинами",
                labels: ["09:00", "12:00", "15:00", "18:00", "21:00"],
                series: [
                    { name: "Пн", values: [4, 9, 12, 7, 2] },
                    { name: "Вт", values: [5, 11, 14, 8, 3] },
                    { name: "Ср", values: [3, 10, 13, 9, 2] },
                    { name: "Чт", values: [6, 12, 16, 10, 4] },
                    { name: "Пт", values: [8, 14, 18, 15, 9] },
                ],
                legend: true,
            };
        case "sparkline":
            return {
                type,
                title: "Тренд за півроку",
                labels: ["Лип", "Сер", "Вер", "Жов", "Лис", "Гру"],
                series: [{ name: "Активні користувачі", values: [310, 325, 298, 340, 362, 388] }],
            };
        default:
            return {
                type,
                title: "Продажі за місяцями",
                labels: ["Січень", "Лютий", "Березень", "Квітень", "Травень"],
                series: [
                    { name: "Продажі", values: [120, 135, 128, 160, 172] },
                    { name: "Витрати", values: [80, 92, 105, 98, 110] },
                ],
                legend: true,
                unit: "тис. грн",
            };
    }
}

/** A count with the noun in the form that goes with it: "1 сегмент", "2 сегменти", "5 сегментів". */
function counted(n: number, one: string, few: string, many: string): string {
    return `${n} ${pluralUk(n, one, few, many)}`;
}

/**
 * One-sentence Ukrainian summary of a chart, used as the accessible name of the chart.
 * Every count takes its plural form, and a chart series is always called «ряд» (ряди, рядів).
 */
export function describeChartSpec(spec: ChartSpec): string {
    const kind = CHART_TYPE_NAMES[spec.type].toLowerCase();
    const head = spec.title ? `${kind} «${spec.title}»` : kind;
    const names = spec.series.map((item) => item.name).join(", ");
    const seriesList = `${pluralUk(spec.series.length, "ряд", "ряди", "рядів")}: ${names || "немає"}`;
    switch (spec.type) {
        case "pie":
        case "donut":
            return `${head}: ${counted(spec.labels.length, "сегмент", "сегменти", "сегментів")}, ряд «${spec.series[0]?.name ?? ""}»`;
        case "funnel":
            return `${head}: ${counted(spec.labels.length, "етап", "етапи", "етапів")}, ряд «${spec.series[0]?.name ?? ""}»`;
        case "sparkline":
            return `${head}: ${counted(spec.series[0]?.values.length ?? 0, "значення", "значення", "значень")}, ряд «${spec.series[0]?.name ?? ""}»`;
        case "radar":
            return `${head}: ${counted(spec.labels.length, "вісь", "осі", "осей")}, ${seriesList}`;
        case "heatmap":
            return `${head}: ${counted(spec.series.length, "ряд", "ряди", "рядів")} і ${counted(spec.labels.length, "колонка", "колонки", "колонок")}`;
        case "bubble":
            return `${head}: ${counted(spec.labels.length, "точка", "точки", "точок")}, розмір за рядом «${spec.series[1]?.name ?? ""}»`;
        default:
            return `${head}: ${counted(spec.labels.length, "позиція", "позиції", "позицій")}, ${seriesList}`;
    }
}

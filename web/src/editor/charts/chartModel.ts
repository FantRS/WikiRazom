/*
 * Chart data without React: turns a ChartSpec into the rows, cells, ticks, legend items and geometry that the renderer
 * draws. Pure, so the renderer (ChartRenderer.tsx, loaded lazily) stays a thin layer over it, and the tests can check it.
 */
import type { ChartSpec, ChartType } from "../chartSpec.js";

/** Series colours in order, as Mantine palette names. The -filled shade is theme-aware in light and dark. */
export const CHART_PALETTE = ["brand", "teal", "orange", "grape", "cyan", "pink", "lime", "yellow"] as const;

/** The same palette as hex, for colour inputs and for names that Mantine does not resolve. */
export const CHART_PALETTE_HEX: Record<string, string> = {
    brand: "#5e5ad6",
    teal: "#12b886",
    orange: "#fd7e14",
    grape: "#be4bdb",
    cyan: "#15aabf",
    pink: "#e64980",
    lime: "#82c91e",
    yellow: "#fab005",
    green: "#40c057",
    red: "#fa5252",
    blue: "#228be6",
    gray: "#868e96",
};

/** Heat colours of the matrix, from low to high. The CSS variables switch with the colour scheme (editor.css). */
export const HEAT_COLORS = ["var(--chart-heat-1)", "var(--chart-heat-2)", "var(--chart-heat-3)", "var(--chart-heat-4)", "var(--chart-heat-5)"];

/** Below this width the funnel shows its stages as a list; at or above it, names sit beside the stages. */
export const FUNNEL_WIDE_MIN = 720;

/** Colour of a series as a Mantine colour: its own (hex or palette name) or the palette slot by position. */
export function seriesColor(series: { color?: string }, index: number): string {
    return series.color ?? CHART_PALETTE[index % CHART_PALETTE.length];
}

/** The same colour as a CSS value, for swatches that are plain HTML (legends). CSS variables pass through. */
export function cssColor(color: string): string {
    if (color.startsWith("#") || color.startsWith("var(")) return color;
    return `var(--mantine-color-${color}-filled)`;
}

/** Hex value of a series colour, for the colour inputs of the editor. */
export function seriesHex(series: { color?: string }, index: number): string {
    const color = seriesColor(series, index);
    return color.startsWith("#") ? color : (CHART_PALETTE_HEX[color] ?? CHART_PALETTE_HEX.brand);
}

/** Slice and stage colours follow the palette by position; a series colour does not change them. */
export function sliceColor(index: number): string {
    return CHART_PALETTE[index % CHART_PALETTE.length];
}

/** Data key of a series in the rows. Series names may hold dots or repeat, so the key is the position. */
export function seriesKey(index: number): string {
    return `s${index}`;
}

const numberFormat = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 2 });

/** Ukrainian number format with at most two decimals (space as the group separator, comma as the decimal mark). */
export function formatNumber(value: number): string {
    return Number.isFinite(value) ? numberFormat.format(value) : "—";
}

/** A value with its unit, for tooltips and the data table. */
export function formatValue(value: number | null, unit?: string): string {
    if (value === null) return "немає даних";
    return unit ? `${formatNumber(value)} ${unit}` : formatNumber(value);
}

export function formatPercent(fraction: number): string {
    return `${formatNumber(Math.round(fraction * 1000) / 10)}%`;
}

/** Numbers of a series, without the gaps. */
export function numbersOf(values: readonly (number | null)[]): number[] {
    return values.filter((value): value is number => value !== null && Number.isFinite(value));
}

/** Repeated names get a counter, so every category and matrix row has a unique key and a unique label. */
export function uniqueNames(names: string[]): string[] {
    const seen = new Map<string, number>();
    return names.map((name) => {
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        return count === 1 ? name : `${name} (${count})`;
    });
}

/** Scatter and bubble x values: numeric labels as given, otherwise the 1-based position. */
export function scatterX(labels: string[]): number[] {
    return labels.map((label, index) => {
        const value = Number(label.replace(",", "."));
        return label.trim() !== "" && Number.isFinite(value) ? value : index + 1;
    });
}

/* ---------------------------------------------------------------- scales */

/**
 * "Nice" ticks: 4 to 6 evenly spaced values with steps of 1, 2, 2.5 or 5 times a power of ten, covering [low, high].
 * The smallest step that gives four to six ticks wins; a range that cannot be split that way falls back to fewer ticks.
 */
export function niceTicks(low: number, high: number, maxTicks = 6): number[] {
    let lo = Math.min(low, high);
    let hi = Math.max(low, high);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        lo = 0;
        hi = 1;
    }
    if (hi - lo < 1e-12) {
        const pad = hi === 0 ? 1 : Math.abs(hi) * 0.1;
        lo -= pad;
        hi += pad;
    }
    const base = Math.floor(Math.log10(hi - lo));
    const steps: number[] = [];
    for (let exponent = base - 2; exponent <= base + 1; exponent += 1) {
        for (const multiple of [1, 2, 2.5, 5]) steps.push(multiple * 10 ** exponent);
    }
    steps.sort((a, b) => a - b);
    const count = (step: number) => Math.ceil(hi / step - 1e-9) - Math.floor(lo / step + 1e-9) + 1;
    const step =
        steps.find((candidate) => count(candidate) >= 4 && count(candidate) <= maxTicks) ??
        steps.find((candidate) => count(candidate) <= maxTicks) ??
        steps[steps.length - 1];
    const first = Math.floor(lo / step + 1e-9);
    const last = Math.ceil(hi / step - 1e-9);
    const ticks: number[] = [];
    for (let index = first; index <= last; index += 1) ticks.push(Number((index * step).toPrecision(12)));
    return ticks;
}

export interface ValueScale {
    domain: [number, number];
    ticks: number[];
}

/**
 * Scale of a value axis. Bars and stacks keep a zero baseline; lines, areas and points get a padded range around their
 * values, so the shape is not flattened against zero. yMin and yMax from the spec win over the computed ends.
 */
export function valueScale(values: number[], options: { includeZero: boolean; yMin?: number; yMax?: number }): ValueScale {
    const finite = values.filter((value) => Number.isFinite(value));
    let low = finite.length ? Math.min(...finite) : 0;
    let high = finite.length ? Math.max(...finite) : 1;
    if (options.includeZero) {
        low = Math.min(low, 0);
        high = Math.max(high, 0);
    } else {
        const pad = high - low > 0 ? (high - low) * 0.06 : Math.max(Math.abs(high) * 0.1, 1);
        low -= pad;
        high += pad;
    }
    const nice = niceTicks(low, high);
    const domainLow = options.yMin ?? nice[0];
    const domainHigh = options.yMax ?? nice[nice.length - 1];
    const top = domainHigh > domainLow ? domainHigh : domainLow + 1;
    const epsilon = (top - domainLow) * 1e-9;
    const ticks = niceTicks(domainLow, top).filter((tick) => tick >= domainLow - epsilon && tick <= top + epsilon);
    return { domain: [domainLow, top], ticks: ticks.length > 0 ? ticks : [domainLow, top] };
}

/** Totals per category of a stacked chart: the sum of the positive values, so the stack reaches its full height. */
export function stackTotals(spec: ChartSpec): number[] {
    return spec.labels.map((_, index) => spec.series.reduce((sum, item) => sum + Math.max(0, item.values[index] ?? 0), 0));
}

/* ---------------------------------------------------------------- rows and cells */

export type ChartRow = Record<string, string | number | null>;

/** Rows for the category charts (bar, line, area, composite, radar): one row per label, one key per series. */
export function categoryRows(spec: ChartSpec): ChartRow[] {
    return spec.labels.map((label, index) => {
        const row: ChartRow = { label };
        spec.series.forEach((item, series) => {
            row[seriesKey(series)] = item.values[index] ?? null;
        });
        return row;
    });
}

/** Scatter series: one Mantine series per spec series, with x and y points that have a value. */
export function scatterSeries(spec: ChartSpec): { name: string; color: string; data: { x: number; y: number }[] }[] {
    const xs = scatterX(spec.labels);
    return spec.series.map((item, series) => ({
        name: item.name,
        color: seriesColor(item, series),
        data: item.values.flatMap((value, index) => (value === null || index >= xs.length ? [] : [{ x: xs[index], y: value }])),
    }));
}

/** Bubble points: x from the labels, y from series 0 and the size from series 1. Points without a value are skipped. */
export function bubbleRows(spec: ChartSpec): { x: number; y: number; z: number }[] {
    const xs = scatterX(spec.labels);
    const [ys, sizes] = [spec.series[0]?.values ?? [], spec.series[1]?.values ?? []];
    return xs.flatMap((x, index) => {
        const y = ys[index] ?? null;
        const z = sizes[index] ?? null;
        return y === null || z === null || z < 0 ? [] : [{ x, y, z }];
    });
}

export interface HeatCell {
    x: string;
    y: string;
    value: number | null;
}

/** Matrix cells for the heatmap: columns are the labels, rows are the series. Names are made unique first. */
export function heatmapCells(spec: ChartSpec): { xNames: string[]; yNames: string[]; cells: HeatCell[] } {
    const xNames = uniqueNames(spec.labels);
    const yNames = uniqueNames(spec.series.map((item) => item.name));
    const cells = spec.series.flatMap((item, row) => xNames.map((x, column) => ({ x, y: yNames[row], value: item.values[column] ?? null })));
    return { xNames, yNames, cells };
}

export interface RoundCell {
    name: string;
    value: number;
    color: string;
    fraction: number;
}

/** Segments of a pie or donut: the first series, negative values drawn as zero. */
export function roundCells(spec: ChartSpec): { cells: RoundCell[]; total: number } {
    const values = (spec.series[0]?.values ?? []).map((value) => (value !== null && value > 0 ? value : 0));
    const total = values.reduce((sum, value) => sum + value, 0);
    const cells = spec.labels.map((name, index) => {
        const value = values[index] ?? 0;
        return { name, value, color: sliceColor(index), fraction: total > 0 ? value / total : 0 };
    });
    return { cells, total };
}

export interface FunnelStage {
    name: string;
    value: number;
    color: string;
    /** Share of the previous stage, null for the first stage or when the previous stage is zero. */
    conversion: number | null;
}

/** Stages of a funnel: the first series, negative values as zero, and the conversion from the previous stage. */
export function funnelStages(spec: ChartSpec): FunnelStage[] {
    const { cells } = roundCells(spec);
    return cells.map((cell, index) => {
        const previous = index > 0 ? cells[index - 1].value : 0;
        return { name: cell.name, value: cell.value, color: cell.color, conversion: index > 0 && previous > 0 ? cell.value / previous : null };
    });
}

/** Geometry of one funnel stage in SVG units: a trapezoid from its width to the next stage's, and the label box beside it. */
export interface FunnelRow {
    index: number;
    top: number;
    height: number;
    d: string;
    labelLeft: number;
    labelWidth: number;
}

/**
 * Stacked trapezoids, one band per stage, widths proportional to the values (the recharts funnel rule). Wide funnels take
 * 60% of the width, centred, and leave the right fifth for the labels; narrow ones take the full width and no labels.
 */
export function funnelRows(stages: readonly FunnelStage[], width: number, height: number, wide: boolean): FunnelRow[] {
    const count = stages.length;
    if (count === 0) return [];
    const gap = 3;
    const band = Math.max(8, (height - gap * (count - 1)) / count);
    const plot = wide ? width * 0.6 : width;
    const centre = width / 2;
    const max = Math.max(0, ...stages.map((stage) => stage.value)) || 1;
    const half = (value: number) => (value / max) * (plot / 2);
    const plotRight = centre + plot / 2;
    return stages.map((stage, index) => {
        const top = index * (band + gap);
        const bottom = top + band;
        const upper = half(stage.value);
        const lower = index < count - 1 ? half(stages[index + 1].value) : upper;
        const d = `M ${centre - upper} ${top} L ${centre + upper} ${top} L ${centre + lower} ${bottom} L ${centre - lower} ${bottom} Z`;
        return { index, top, height: band, d, labelLeft: plotRight + 16, labelWidth: Math.max(96, width - plotRight - 16) };
    });
}

/** The last drawn value of the first series (for the sparkline caption). */
export function lastValue(spec: ChartSpec): number | null {
    const values = spec.series[0]?.values ?? [];
    for (let index = values.length - 1; index >= 0; index -= 1) {
        const value = values[index];
        if (value !== null) return value;
    }
    return null;
}

/** Types drawn with a circle instead of axes. */
export function isRoundType(type: ChartType): boolean {
    return type === "pie" || type === "donut";
}

/** Y domain from yMin and yMax, with "auto" for the side that is not set. Undefined when neither is set. */
export function valueDomain(spec: ChartSpec): [number | "auto", number | "auto"] | undefined {
    if (spec.yMin === undefined && spec.yMax === undefined) return undefined;
    return [spec.yMin ?? "auto", spec.yMax ?? "auto"];
}

/* ---------------------------------------------------------------- composite axes */

/**
 * The value axis of each composite series. An explicit series axis wins. Otherwise a line goes on the right when its
 * largest value is more than four times away from the largest bar or area value (in either direction).
 */
export function compositeAxes(spec: ChartSpec): ("left" | "right")[] {
    const kinds = spec.series.map((item) => item.type ?? "bar");
    const baseMax = Math.max(0, ...spec.series.filter((_, index) => kinds[index] !== "line").flatMap((item) => numbersOf(item.values)));
    return spec.series.map((item, index) => {
        if (item.axis) return item.axis;
        if (kinds[index] !== "line" || baseMax <= 0) return "left";
        const lineMax = Math.max(0, ...numbersOf(item.values));
        if (lineMax <= 0) return "left";
        return Math.max(baseMax / lineMax, lineMax / baseMax) > 4 ? "right" : "left";
    });
}

/** Unit of a composite series: its own, else the chart's. */
export function seriesUnit(item: { unit?: string }, spec: ChartSpec): string | undefined {
    return item.unit ?? spec.unit;
}

/** Name of the labels column: the data table and the CSV use it as the first header. */
export function tableHeader(type: ChartType): string {
    switch (type) {
        case "scatter":
        case "bubble":
            return "X";
        case "radar":
            return "Вісь";
        case "funnel":
            return "Етап";
        case "pie":
        case "donut":
            return "Сегмент";
        case "heatmap":
            return "Колонка";
        default:
            return "Категорія";
    }
}

/* ---------------------------------------------------------------- legend */

export interface LegendItem {
    /** A CSS colour (hex, palette variable or a CSS variable). */
    color: string;
    label: string;
    value?: string;
}

export interface LegendSpec {
    items: LegendItem[];
    /** Heatmap: the colour scale, low to high, with its end labels. */
    scale?: { colors: string[]; from: string; to: string };
}

/**
 * What the one legend shows for a chart, or null for none. Pie and donut list their segments with value and share;
 * a funnel lists its stages only when it is too narrow for labels beside them. Heatmaps show the colour scale.
 */
export function legendFor(spec: ChartSpec, width: number): LegendSpec | null {
    const legend = spec.legend;
    switch (spec.type) {
        case "sparkline":
            return null;
        case "pie":
        case "donut": {
            if (legend === false) return null;
            const { cells } = roundCells(spec);
            return {
                items: cells.map((cell) => ({ color: cssColor(cell.color), label: cell.name, value: `${formatNumber(cell.value)} · ${formatPercent(cell.fraction)}` })),
            };
        }
        case "funnel": {
            if (legend === false || width >= FUNNEL_WIDE_MIN) return null;
            return {
                items: funnelStages(spec).map((stage) => ({
                    color: cssColor(stage.color),
                    label: stage.name,
                    value: stage.conversion === null ? formatNumber(stage.value) : `${formatNumber(stage.value)} · ${formatPercent(stage.conversion)}`,
                })),
            };
        }
        case "heatmap":
            return legend === false ? null : { items: [], scale: { colors: HEAT_COLORS, from: "Менше", to: "Більше" } };
        case "bubble":
            return legend ? { items: spec.series.slice(0, 1).map((item, index) => ({ color: cssColor(seriesColor(item, index)), label: item.name })) } : null;
        default: {
            const shown = legend ?? (spec.series.length > 1 || spec.type === "composite");
            if (!shown) return null;
            return { items: spec.series.map((item, index) => ({ color: cssColor(seriesColor(item, index)), label: item.name })) };
        }
    }
}

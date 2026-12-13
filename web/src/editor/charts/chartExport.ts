/*
 * Chart export: the data as CSV and the drawn chart as PNG. The CSV rows and the SVG markup are pure or DOM-only helpers
 * (tested in jsdom); the PNG path reads the rendered figure, so it runs in the browser only.
 */
import type { ChartSpec } from "../chartSpec.js";
import { CHART_TYPE_LABELS } from "../chartSpec.js";
import { csvField } from "../../components/table/csv.js";
import { seriesUnit, tableHeader } from "./chartModel.js";

/* ---------------------------------------------------------------- CSV */

const BOM = "﻿";
const ROW_END = "\r\n";
/** The field separator of the admin tables' CSV (components/table/csv.ts): Excel in Ukrainian locales reads it. */
const SEPARATOR = ";";

/** One CSV cell. Numbers keep their value with a comma decimal mark, so the formula guard of csvField does not touch them. */
function cell(value: string | number | null): string {
    if (value === null) return "";
    return typeof value === "number" ? String(value).replace(".", ",") : csvField(value);
}

/** Header and rows of the chart data: the labels come first, then one column per series, as in the chart's data table. */
export function chartTable(spec: ChartSpec): { headers: string[]; rows: (string | number | null)[][] } {
    const headers = [
        tableHeader(spec.type),
        ...spec.series.map((item) => {
            const unit = seriesUnit(item, spec);
            return unit ? `${item.name} (${unit})` : item.name;
        }),
    ];
    const rows = spec.labels.map((label, index) => [label, ...spec.series.map((item) => item.values[index] ?? null)]);
    return { headers, rows };
}

/** CSV text of a chart: UTF-8 with a byte-order mark, CRLF line ends, and the same separator as the admin tables. */
export function chartCsv(spec: ChartSpec): string {
    const { headers, rows } = chartTable(spec);
    const lines = [headers.map(cell), ...rows.map((row) => row.map(cell))];
    return `${BOM}${lines.map((line) => line.join(SEPARATOR)).join(ROW_END)}`;
}

/** A file name from the title (or the chart type): no characters that Windows or macOS refuse, at most 80 characters. */
export function chartFileBase(spec: ChartSpec): string {
    const raw = (spec.title ?? CHART_TYPE_LABELS[spec.type]).replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
    return raw.slice(0, 80).trim() || "графік";
}

/* ---------------------------------------------------------------- SVG */

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Presentation properties copied from the page onto every SVG element. The page resolves its CSS variables and classes
 * into these computed values, so the standalone image needs no stylesheet and no var() references.
 */
const COPIED_PROPERTIES = [
    "fill",
    "fill-opacity",
    "stroke",
    "stroke-opacity",
    "stroke-width",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "opacity",
    "visibility",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "text-anchor",
    "dominant-baseline",
    "stop-color",
    "stop-opacity",
];

/**
 * Standalone SVG markup of a rendered chart at the given size. Each element gets its computed styles as inline style, so
 * the colours and fonts that the page resolved are kept. Needs the live DOM (getComputedStyle).
 */
export function svgMarkup(svg: SVGSVGElement, width: number, height: number): string {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const sources: Element[] = [svg, ...Array.from(svg.querySelectorAll("*"))];
    const copies: Element[] = [clone, ...Array.from(clone.querySelectorAll("*"))];
    sources.forEach((source, index) => {
        const computed = getComputedStyle(source);
        const declarations = COPIED_PROPERTIES.map((property) => {
            const value = computed.getPropertyValue(property);
            return value ? `${property}:${value}` : "";
        }).filter(Boolean);
        const existing = source.getAttribute("style") ?? "";
        copies[index].setAttribute("style", [existing, ...declarations].filter(Boolean).join(";"));
    });
    // A namespaced attribute, so the serializer does not write a second xmlns next to its own (that is not well-formed).
    clone.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns", SVG_NS);
    clone.setAttribute("width", String(width));
    clone.setAttribute("height", String(height));
    return new XMLSerializer().serializeToString(clone);
}

/** The markup as an SVG file in memory; an image loaded from its object URL does not taint the canvas (no external references in it). */
export function svgBlob(markup: string): Blob {
    return new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
}

/* ---------------------------------------------------------------- PNG */

/** The PNG is drawn at twice the on-screen size, so text and lines stay sharp on high-density screens. */
const EXPORT_SCALE = 2;
const PAD = 24;
/** Height of one line of the head (the title and the unit). */
const HEAD_LINE = 20;
const GAP = 12;
/** Space between the title and the last value on the head's first line. */
const LAST_GAP = 12;
/** The title wraps to at most this many lines; a longer one is cut with an ellipsis. */
const TITLE_MAX_LINES = 2;
const LEGEND_ROW = 20;
const LEGEND_GAP_X = 16;
const LEGEND_GAP_Y = 6;
const DOT = 8;
const SCALE_CELL = 14;
const SCALE_CELL_GAP = 2;
const SCALE_CELLS = 5;
const TITLE_FONT = 650;
const TEXT_SIZE = 12.5;

/** The text cut to fit the width: an ellipsis at the end when something is left out. `measure` gives a width in pixels. */
export function ellipsize(text: string, maxWidth: number, measure: (value: string) => number): string {
    if (measure(text) <= maxWidth) return text;
    let cut = text;
    while (cut.length > 0 && measure(`${cut.trimEnd()}…`) > maxWidth) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
}

/**
 * The text as lines that fit the width. Words wrap; a word wider than a line is cut with an ellipsis. At most `maxLines`
 * lines: when the text does not fit in them, the last line takes the rest of it, cut with an ellipsis.
 */
export function wrapText(text: string, maxWidth: number, maxLines: number, measure: (value: string) => number): string[] {
    const limit = Math.max(1, maxLines);
    const groups: string[][] = [];
    let current: string[] = [];
    for (const word of text.split(/\s+/).filter(Boolean)) {
        if (current.length > 0 && measure([...current, word].join(" ")) > maxWidth) {
            groups.push(current);
            current = [word];
        } else {
            current.push(word);
        }
    }
    if (current.length > 0) groups.push(current);
    const lines = groups.map((group) => group.join(" "));
    if (lines.length > limit) {
        const rest = lines.slice(limit - 1).join(" ");
        lines.length = limit - 1;
        lines.push(rest);
    }
    return lines.map((line) => ellipsize(line, maxWidth, measure));
}

/** The head above the chart: the title in lines, then the unit beside its last line or on a line of its own. */
interface HeadLayout {
    /** Lines the head takes. At least one when a last value is shown on the first line. */
    lines: number;
    titleLines: string[];
    /** The unit follows the last title line, after " · ". */
    unitInline: boolean;
    /** The unit on its own line, when it does not fit beside the title. */
    unitLine?: string;
}

function layoutHead(measurer: CanvasRenderingContext2D, spec: ChartSpec, last: string, width: number, family: string): HeadLayout {
    const titleFont = `${TITLE_FONT} 14px ${family}`;
    const unitFont = `400 14px ${family}`;
    const measureIn = (font: string) => (value: string) => {
        measurer.font = font;
        return measurer.measureText(value).width;
    };
    // The last value sits at the right edge of the first line, so the title keeps clear of it.
    const room = width - (last ? measureIn(`400 ${TEXT_SIZE}px ${family}`)(last) + LAST_GAP : 0);
    const titleLines = spec.title ? wrapText(spec.title, room, TITLE_MAX_LINES, measureIn(titleFont)) : [];
    let unitInline = false;
    let unitLine: string | undefined;
    if (spec.unit) {
        const lastTitle = titleLines[titleLines.length - 1];
        const fitsInline = lastTitle !== undefined && measureIn(titleFont)(lastTitle) + measureIn(unitFont)(` · ${spec.unit}`) <= room;
        if (fitsInline) unitInline = true;
        else unitLine = ellipsize(spec.unit, room, measureIn(unitFont));
    }
    const lines = Math.max(titleLines.length + (unitLine ? 1 : 0), last ? 1 : 0);
    return { lines, titleLines, unitInline, unitLine };
}

/** Resolves a CSS value (a variable or a colour) to the computed colour, by reading it from a probe inside the figure. */
function resolveColor(host: HTMLElement, value: string, property: "color" | "backgroundColor"): string {
    const probe = document.createElement("span");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style[property] = value;
    host.appendChild(probe);
    const resolved = getComputedStyle(probe)[property];
    probe.remove();
    return resolved;
}

interface TextRun {
    text: string;
    font: string;
    size: number;
    color: string;
}

interface LegendEntry {
    color?: string;
    name: string;
    value?: string;
}

interface LegendScale {
    colors: string[];
    from: string;
    to: string;
}

/** Text drawn over the SVG by HTML (funnel labels, donut centre): its spans, with their computed fonts and colours. */
function runsOf(container: Element): TextRun[] {
    return Array.from(container.querySelectorAll("span"))
        .map((span) => {
            const style = getComputedStyle(span);
            return {
                text: span.textContent ?? "",
                font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
                size: parseFloat(style.fontSize),
                color: style.color,
            };
        })
        .filter((run) => run.text !== "");
}

function readLegend(figure: HTMLElement): { items: LegendEntry[]; scale?: LegendScale } {
    const items: LegendEntry[] = [];
    let scale: LegendScale | undefined;
    for (const item of Array.from(figure.querySelectorAll(".editor-chart-legend > li"))) {
        if (item.classList.contains("editor-chart-legend-scale")) {
            const names = Array.from(item.querySelectorAll(".editor-chart-legend-name")).map((node) => node.textContent ?? "");
            scale = {
                colors: Array.from(item.querySelectorAll(".editor-chart-scale-cell")).map((node) => getComputedStyle(node).backgroundColor),
                from: names[0] ?? "",
                to: names[1] ?? "",
            };
            continue;
        }
        const dot = item.querySelector(".editor-chart-dot");
        const value = item.querySelector(".editor-chart-legend-value")?.textContent;
        items.push({
            color: dot ? getComputedStyle(dot).backgroundColor : undefined,
            name: item.querySelector(".editor-chart-legend-name")?.textContent ?? "",
            value: value || undefined,
        });
    }
    return scale ? { items, scale } : { items };
}

/** Draws the legend in rows that wrap at the chart width. Returns its height and the drawing step. */
function layoutLegend(ctx: CanvasRenderingContext2D, legend: { items: LegendEntry[]; scale?: LegendScale }, maxWidth: number, family: string, colors: Colors) {
    const font = `400 ${TEXT_SIZE}px ${family}`;
    ctx.font = font;
    // Pieces measure with ctx (a scratch canvas) and draw on the target the caller passes in.
    type Piece = { width: number; draw: (target: CanvasRenderingContext2D, x: number, y: number) => void };
    const measure = (value: string) => ctx.measureText(value).width;
    const pieces: Piece[] = legend.items.map((entry) => {
        const dotWidth = entry.color ? DOT + 8 : 0;
        // An entry wider than the chart is cut: its value first, then its name, each with an ellipsis.
        const value = entry.value ? ellipsize(entry.value, maxWidth - dotWidth, measure) : undefined;
        const valueWidth = value ? 6 + measure(value) : 0;
        const name = ellipsize(entry.name, maxWidth - dotWidth - valueWidth, measure);
        const nameWidth = measure(name);
        return {
            width: dotWidth + nameWidth + valueWidth,
            draw: (target, x, y) => {
                target.font = font;
                if (entry.color) {
                    target.fillStyle = entry.color;
                    target.beginPath();
                    target.arc(x + DOT / 2, y, DOT / 2, 0, Math.PI * 2);
                    target.fill();
                }
                let cursor = x + dotWidth;
                target.fillStyle = colors.muted;
                target.fillText(name, cursor, y);
                cursor += nameWidth;
                if (value) {
                    target.fillStyle = colors.faint;
                    target.fillText(value, cursor + 6, y);
                }
            },
        };
    });
    if (legend.scale) {
        const scale = legend.scale;
        const cells = SCALE_CELLS * SCALE_CELL + (SCALE_CELLS - 1) * SCALE_CELL_GAP;
        // The end labels are cut when the scale would be wider than the chart.
        const labelRoom = Math.max(0, (maxWidth - cells - 16) / 2);
        const from = ellipsize(scale.from, labelRoom, measure);
        const to = ellipsize(scale.to, labelRoom, measure);
        const scaleWidth = measure(from) + 8 + cells + 8 + measure(to);
        pieces.push({
            width: scaleWidth,
            draw: (target, x, y) => {
                target.font = font;
                target.fillStyle = colors.muted;
                target.fillText(from, x, y);
                let cursor = x + target.measureText(from).width + 8;
                for (const color of scale.colors) {
                    target.fillStyle = color;
                    target.fillRect(cursor, y - 4, SCALE_CELL, 8);
                    cursor += SCALE_CELL + SCALE_CELL_GAP;
                }
                cursor += 8 - SCALE_CELL_GAP;
                target.fillStyle = colors.muted;
                target.fillText(to, cursor, y);
            },
        });
    }
    // Each piece gets its row and its x; the rows follow each other with LEGEND_GAP_Y between them.
    const placed: { x: number; y: number; piece: Piece }[] = [];
    let x = 0;
    let row = 0;
    for (const piece of pieces) {
        if (x > 0 && x + piece.width > maxWidth) {
            x = 0;
            row += 1;
        }
        placed.push({ x, y: row * (LEGEND_ROW + LEGEND_GAP_Y), piece });
        x += piece.width + LEGEND_GAP_X;
    }
    const height = pieces.length === 0 ? 0 : (row + 1) * LEGEND_ROW + row * LEGEND_GAP_Y;
    return {
        height,
        draw: (target: CanvasRenderingContext2D, originX: number, top: number) => {
            for (const { x, y, piece } of placed) piece.draw(target, originX + x, top + y + LEGEND_ROW / 2);
        },
    };
}

interface Colors {
    surface: string;
    text: string;
    muted: string;
    faint: string;
}

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("Графік не вдалося відтворити як зображення"));
        image.src = src;
    });
}

/**
 * PNG of a rendered chart: the title and unit, the chart drawn from its SVG, the HTML labels of the funnel and the donut,
 * and the legend, all on the surface colour of the active theme. Throws when the chart is not drawn yet.
 */
export async function chartPngBlob(figure: HTMLElement, spec: ChartSpec): Promise<Blob> {
    // The chart is the largest SVG of the canvas: Mantine also renders small colour swatches of the tooltip there.
    let svg: SVGSVGElement | null = null;
    let area = 0;
    for (const candidate of Array.from(figure.querySelectorAll<SVGSVGElement>(".editor-chart-canvas svg"))) {
        const rect = candidate.getBoundingClientRect();
        if (rect.width * rect.height > area) {
            area = rect.width * rect.height;
            svg = candidate;
        }
    }
    const box = svg?.getBoundingClientRect();
    if (!svg || !box || box.width <= 0 || box.height <= 0) throw new Error("Графік ще не намальовано");

    const colors: Colors = {
        surface: resolveColor(figure, "var(--app-surface)", "backgroundColor"),
        text: resolveColor(figure, "var(--app-text)", "color"),
        muted: resolveColor(figure, "var(--app-text-muted)", "color"),
        faint: resolveColor(figure, "var(--app-text-faint)", "color"),
    };
    const family = getComputedStyle(figure).fontFamily;
    const width = box.width;
    const height = box.height;
    const last = figure.querySelector(".editor-chart-last")?.textContent ?? "";
    const legend = readLegend(figure);

    const measurer = document.createElement("canvas").getContext("2d");
    if (!measurer) throw new Error("Canvas недоступний");
    const legendLayout = layoutLegend(measurer, legend, width, family, colors);
    // The head is laid out before the canvas height is known: its line count decides where the chart starts.
    const head = layoutHead(measurer, spec, last, width, family);
    const hasHead = head.lines > 0;
    const headHeight = head.lines * HEAD_LINE;
    const chartTop = PAD + headHeight + (hasHead ? GAP : 0);
    const legendTop = chartTop + height + (legendLayout.height > 0 ? GAP : 0);
    const cssWidth = width + PAD * 2;
    const cssHeight = legendTop + legendLayout.height + PAD;

    // Positions of the HTML overlays, relative to the SVG, so they land where the page drew them.
    const relative = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height };
    };
    const funnelLabels = Array.from(figure.querySelectorAll(".editor-chart-funnel-label")).map((element) => ({
        at: relative(element),
        runs: runsOf(element),
    }));
    const centre = figure.querySelector(".editor-chart-donut-centre");
    const centreRuns = centre ? runsOf(centre) : [];
    const centreAt = centre ? relative(centre) : null;

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(cssWidth * EXPORT_SCALE);
    canvas.height = Math.ceil(cssHeight * EXPORT_SCALE);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas недоступний");
    ctx.setTransform(EXPORT_SCALE, 0, 0, EXPORT_SCALE, 0, 0);

    ctx.fillStyle = colors.surface;
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    if (hasHead) {
        ctx.textBaseline = "top";
        ctx.textAlign = "left";
        head.titleLines.forEach((line, index) => {
            const y = PAD + index * HEAD_LINE;
            ctx.font = `${TITLE_FONT} 14px ${family}`;
            ctx.fillStyle = colors.text;
            ctx.fillText(line, PAD, y);
            if (head.unitInline && index === head.titleLines.length - 1) {
                // Measured in the title's font, before the unit's font is set.
                const x = PAD + ctx.measureText(line).width;
                ctx.font = `400 14px ${family}`;
                ctx.fillStyle = colors.faint;
                ctx.fillText(` · ${spec.unit ?? ""}`, x, y);
            }
        });
        if (head.unitLine) {
            ctx.font = `400 14px ${family}`;
            ctx.fillStyle = colors.faint;
            ctx.fillText(head.unitLine, PAD, PAD + head.titleLines.length * HEAD_LINE);
        }
        if (last) {
            ctx.font = `400 ${TEXT_SIZE}px ${family}`;
            ctx.fillStyle = colors.muted;
            ctx.textAlign = "right";
            ctx.fillText(last, PAD + width, PAD + 1);
            ctx.textAlign = "left";
        }
    }

    const svgUrl = URL.createObjectURL(svgBlob(svgMarkup(svg, width, height)));
    let image: HTMLImageElement;
    try {
        image = await loadImage(svgUrl);
    } finally {
        URL.revokeObjectURL(svgUrl);
    }
    ctx.drawImage(image, PAD, chartTop, width, height);

    // Overlay positions are relative to the SVG, which is drawn at (PAD, chartTop).
    // Funnel labels: their spans run on one line, centred on the stage.
    ctx.textBaseline = "middle";
    for (const label of funnelLabels) {
        let cursor = PAD + label.at.x;
        const centreY = chartTop + label.at.y + label.at.height / 2;
        label.runs.forEach((run, index) => {
            // The label is a flex row with a 6px gap; a leading space does not start a flex item's line, so it is dropped.
            const text = run.text.trimStart();
            ctx.font = run.font;
            ctx.fillStyle = run.color;
            if (index > 0) cursor += 6;
            ctx.fillText(text, cursor, centreY);
            cursor += ctx.measureText(text).width;
        });
    }

    // Donut centre: the total, the unit and the caption, one under another.
    if (centreAt && centreRuns.length > 0) {
        const lineGap = 2;
        const lineHeights = centreRuns.map((run) => run.size * 1.25);
        const total = lineHeights.reduce((sum, value) => sum + value, 0) + lineGap * (centreRuns.length - 1);
        const midX = PAD + centreAt.x + centreAt.width / 2;
        let y = chartTop + centreAt.y + centreAt.height / 2 - total / 2;
        centreRuns.forEach((run, index) => {
            ctx.font = run.font;
            ctx.fillStyle = run.color;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillText(run.text, midX, y);
            y += lineHeights[index] + lineGap;
        });
        ctx.textAlign = "left";
    }

    if (legendLayout.height > 0) {
        ctx.textBaseline = "middle";
        legendLayout.draw(ctx, PAD, legendTop);
    }

    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG не вдалося створити"))), "image/png");
    });
}

/** Saves a blob as a file, the same way downloadCsv saves the CSV. */
export function downloadBlob(fileName: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

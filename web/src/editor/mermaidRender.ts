/*
 * Mermaid rendering to SVG. The library is imported the first time a diagram is shown, so pages without diagrams do
 * not load it. Renders run one after another: Mermaid keeps global state while it renders.
 *
 * The theme is the "base" theme with every colour set from the app's tokens (styles.css), for each colour scheme.
 * The tokens are listed here per scheme, not read from the page: a render must not pick up a half-switched page.
 * Mermaid's colour maths cannot read var() or rgba(), so translucent tokens are blended to hex first.
 */
import type { Mermaid } from "mermaid";

let loader: Promise<Mermaid> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

/** Loads Mermaid once and shares the module between all diagrams. */
export function loadMermaid(): Promise<Mermaid> {
    if (!loader) {
        loader = import("mermaid").then((module) => module.default);
        loader.catch(() => {
            loader = null;
        });
    }
    return loader;
}

function appFontFamily(): string {
    if (typeof document === "undefined") return "system-ui, sans-serif";
    const value = getComputedStyle(document.documentElement).getPropertyValue("--mantine-font-family").trim();
    return value || "system-ui, sans-serif";
}

/** The tokens of styles.css that a diagram uses, per colour scheme. Keep in step with :root and the dark block there. */
interface DiagramTokens {
    /** The card the diagram sits on (--app-surface). */
    surface: string;
    /** Raised surface, used for node fills (--app-surface-raised). */
    raised: string;
    sunken: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
    accentSoft: string;
}

const DIAGRAM_TOKENS: Record<"light" | "dark", DiagramTokens> = {
    light: {
        surface: "#ffffff",
        raised: "#ffffff",
        sunken: "#f3f4f7",
        border: "#e6e8ee",
        text: "#1a1d26",
        muted: "#646b7a",
        accent: "#5e5ad6",
        accentSoft: "rgba(94, 90, 214, 0.1)",
    },
    dark: {
        surface: "#15171e",
        raised: "#1b1e26",
        sunken: "#111318",
        border: "rgba(255, 255, 255, 0.07)",
        text: "#e4e6eb",
        muted: "#9aa0ad",
        accent: "#8480ea",
        accentSoft: "rgba(132, 128, 234, 0.14)",
    },
};

type Rgb = [number, number, number];

/** Reads a hex colour or an rgba() colour; anything else is null. */
function parseColor(value: string): { rgb: Rgb; alpha: number } | null {
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex) {
        const n = parseInt(hex[1], 16);
        return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
    }
    const rgba = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)$/i.exec(value);
    if (rgba) {
        const alpha = rgba[4] === undefined ? 1 : rgba[4].endsWith("%") ? parseFloat(rgba[4]) / 100 : parseFloat(rgba[4]);
        return { rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], alpha };
    }
    return null;
}

/** A colour as hex: translucent colours are blended over the surface they sit on. */
function toHex(value: string, over: string): string {
    const top = parseColor(value);
    const base = parseColor(over);
    if (!top || !base) return value;
    const mix = top.rgb.map((channel, index) => Math.round(channel * top.alpha + base.rgb[index] * (1 - top.alpha)));
    return `#${mix.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Mermaid "base" theme variables for one colour scheme. Nodes are the raised surface with an accent border and app text;
 * the secondary and tertiary fills are the accent tint. Gradients and drop shadows are off: they made the nodes glow.
 */
export function mermaidThemeVariables(dark: boolean): Record<string, unknown> {
    const tokens = DIAGRAM_TOKENS[dark ? "dark" : "light"];
    const tint = toHex(tokens.accentSoft, tokens.raised);
    const border = toHex(tokens.border, tokens.surface);
    return {
        background: tokens.surface,
        fontFamily: appFontFamily(),
        fontSize: "14px",
        textColor: tokens.text,
        titleColor: tokens.text,
        primaryColor: tokens.raised,
        primaryTextColor: tokens.text,
        primaryBorderColor: tokens.accent,
        secondaryColor: tint,
        secondaryTextColor: tokens.text,
        secondaryBorderColor: tokens.accent,
        tertiaryColor: tint,
        tertiaryTextColor: tokens.text,
        tertiaryBorderColor: tokens.accent,
        mainBkg: tokens.raised,
        nodeBkg: tokens.raised,
        nodeBorder: tokens.accent,
        nodeTextColor: tokens.text,
        // Lines and arrows in the muted text colour; edge labels are painted in the card colour, so a line never runs through a label.
        lineColor: tokens.muted,
        arrowheadColor: tokens.muted,
        edgeLabelBackground: tokens.surface,
        clusterBkg: tokens.sunken,
        clusterBorder: border,
        // Flat look: a solid border instead of Mermaid's gradient, and no drop shadow.
        useGradient: false,
        dropShadow: "none",
        noteBkgColor: tokens.sunken,
        noteTextColor: tokens.text,
        noteBorderColor: border,
        actorBkg: tokens.raised,
        actorBorder: tokens.accent,
        actorTextColor: tokens.text,
        actorLineColor: tokens.muted,
        signalColor: tokens.muted,
        signalTextColor: tokens.text,
        labelBoxBkgColor: tokens.raised,
        labelBoxBorderColor: border,
        labelTextColor: tokens.text,
        loopTextColor: tokens.text,
        activationBkgColor: tint,
        activationBorderColor: tokens.accent,
        // Pie slices: the accent first, then the chart palette.
        pie1: tokens.accent,
        pie2: "#12b886",
        pie3: "#fd7e14",
        pie4: "#be4bdb",
        pie5: "#15aabf",
        pie6: "#e64980",
        pieTitleTextColor: tokens.text,
        pieSectionTextColor: tokens.text,
        pieLegendTextColor: tokens.text,
        pieStrokeColor: tokens.surface,
        pieOuterStrokeColor: border,
    };
}

/**
 * Stylesheet inside the diagram: rounded node corners, no shadows, and fully opaque edge label boxes. Mermaid writes
 * these as SVG attributes and filters, and a stylesheet in the SVG overrides them. The label fill comes from themeVariables.
 */
const DIAGRAM_CSS = [
    ".node rect, .node polygon, .node circle, .node ellipse, .node path { filter: none; }",
    ".node rect { rx: 10px; ry: 10px; }",
    ".cluster rect { rx: 12px; ry: 12px; }",
    ".edgeLabel rect, .labelBkg { opacity: 1; }",
    ".edgeLabel { background-color: transparent; }",
    ".edgePath .path, .flowchart-link { stroke-linecap: round; }",
].join("\n");

/**
 * Renders a diagram to an SVG string. Strict security level: Mermaid sanitises labels and runs no scripts.
 * Rejects with the parser's own message when the source is not valid Mermaid.
 */
export function renderMermaid(source: string, dark: boolean): Promise<string> {
    const job = queue.then(async () => {
        const mermaid = await loadMermaid();
        mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            // Labels are SVG text, not foreignObject HTML: the sanitiser then forbids foreignObject without losing labels.
            htmlLabels: false,
            // The "base" theme takes its colours from themeVariables only, so the tokens decide every colour.
            theme: "base",
            darkMode: dark,
            themeVariables: mermaidThemeVariables(dark),
            themeCSS: DIAGRAM_CSS,
            fontFamily: appFontFamily(),
            flowchart: { curve: "basis", htmlLabels: false, nodeSpacing: 40, rankSpacing: 50, useMaxWidth: true },
        });
        counter += 1;
        const id = `wikirazom-mermaid-${counter}`;
        try {
            const { svg } = await mermaid.render(id, source);
            return svg;
        } finally {
            // Mermaid leaves its measuring element behind when a render fails; remove both possible leftovers.
            document.getElementById(id)?.remove();
            document.getElementById(`d${id}`)?.remove();
        }
    });
    queue = job.catch(() => undefined);
    return job;
}

/** Message of a render failure, without the stack. */
export function describeMermaidError(error: unknown): string {
    if (error instanceof Error) return error.message.trim() || "Невідома помилка";
    if (typeof error === "string") return error.trim() || "Невідома помилка";
    return "Невідома помилка";
}

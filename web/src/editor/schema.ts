/*
 * The editor schema: BlockNote's default blocks plus the wiki's blocks (chart, kpi, mermaid, math, callout).
 * Read mode and edit mode use this one schema, so a reader sees exactly what the author sees.
 * Plain TypeScript: the block renderers are React components created with createElement, so this file has no JSX.
 */
import { createElement } from "react";
import { BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { createReactBlockSpec } from "@blocknote/react";
import { CALLOUT_TYPES } from "./markdown-core";
import { CalloutBlockNode } from "./CalloutBlock";
import { ChartBlockNode } from "./ChartBlock";
import { codeBlockSpec } from "./codeBlock";
import { KpiBlockNode } from "./KpiBlock";
import { withLazyImages } from "./lazyImages";
import { MathBlockNode, DEFAULT_MATH_SOURCE } from "./MathBlock";
import { MermaidBlockNode } from "./MermaidBlock";
import { DEFAULT_MERMAID_SOURCE } from "./mermaidTemplates";

const chartBlock = createReactBlockSpec(
    {
        type: "chart",
        propSchema: {
            spec: { default: "" },
        },
        content: "none",
    },
    {
        render: ({ block, editor }) => createElement(ChartBlockNode, { block, editor }),
    },
);

const kpiBlock = createReactBlockSpec(
    {
        type: "kpi",
        propSchema: {
            spec: { default: "" },
        },
        content: "none",
    },
    {
        render: ({ block, editor }) => createElement(KpiBlockNode, { block, editor }),
    },
);

const mermaidBlock = createReactBlockSpec(
    {
        type: "mermaid",
        propSchema: {
            source: { default: DEFAULT_MERMAID_SOURCE },
        },
        content: "none",
    },
    {
        render: ({ block, editor }) => createElement(MermaidBlockNode, { block, editor }),
    },
);

const mathBlock = createReactBlockSpec(
    {
        type: "math",
        propSchema: {
            source: { default: DEFAULT_MATH_SOURCE },
        },
        content: "none",
    },
    {
        render: ({ block, editor }) => createElement(MathBlockNode, { block, editor }),
    },
);

const calloutBlock = createReactBlockSpec(
    {
        type: "callout",
        propSchema: {
            type: { default: "note", values: CALLOUT_TYPES },
        },
        content: "inline",
    },
    {
        render: ({ block, editor, contentRef }) => createElement(CalloutBlockNode, { block, editor, contentRef }),
    },
);

/** Schema of the page editor and of the page reader. */
export const editorSchema = BlockNoteSchema.create({
    blockSpecs: {
        ...defaultBlockSpecs,
        // The stock image block (same node, same Markdown), with its pictures loading when they near the viewport.
        image: withLazyImages(defaultBlockSpecs.image),
        // Same node type as the stock code block (same Markdown fences), with the wiki's header and copy button.
        codeBlock: codeBlockSpec(),
        chart: chartBlock(),
        kpi: kpiBlock(),
        mermaid: mermaidBlock(),
        math: mathBlock(),
        callout: calloutBlock(),
    },
});

export type EditorSchema = typeof editorSchema;

/**
 * BlockNote's Ukrainian dictionary. Modules that need it import it from here: a dynamic import of the whole locales
 * barrel keeps all 23 dictionaries in its chunk, while this named export lets the bundler drop the other 22.
 */
export { uk } from "@blocknote/core/locales";

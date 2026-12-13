/**
 * The editor's AI write menu (web/src/ai/AiWriteMenu.tsx) must not lose the chart, mermaid and math blocks of the text it
 * works on. The menu itself needs the browser, so this checks what it relies on: the text it sends carries those sources
 * (the save path's Markdown, markdown.ts toMarkdown), and the replacement check refuses an answer that drops or changes one.
 * Replacing removes the selected blocks, so the check decides whether Замінити may run.
 */
import { describe, expect, it } from "vitest";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { keepsSourceBlocks } from "../../web/src/ai/writeResult.js";
import { sampleChartSpec, stringifyChartSpec } from "../../web/src/editor/chartSpec.js";
import { fromCoreBlocks, prepareForMarkdown, tidyCalloutMarkdown, type CoreBlock } from "../../web/src/editor/markdown-core.js";

const editor = ServerBlockNoteEditor.create();

type Serialize = Parameters<typeof editor.blocksToMarkdownLossy>[0];

/** The text the menu sends: the steps of toMarkdown (web/src/editor/markdown.ts), awaited because the server editor is async. */
async function sentText(blocks: CoreBlock[]): Promise<string> {
    return tidyCalloutMarkdown(await editor.blocksToMarkdownLossy(prepareForMarkdown(blocks) as unknown as Serialize));
}

/** The blocks the menu gets back from the model's Markdown: the steps of fromMarkdown (web/src/editor/markdown.ts). */
async function replyBlocks(markdown: string): Promise<CoreBlock[]> {
    const parsed = await editor.tryParseMarkdownToBlocks(markdown);
    return fromCoreBlocks(parsed as unknown as CoreBlock[]);
}

function text(value: string) {
    return [{ type: "text", text: value, styles: {} }];
}

const MERMAID = "flowchart TD\n    A[Старт] --> B[Кінець]";
const TEX = "\\int_0^1 x^2\\,dx = \\frac{1}{3}";

describe("the text the AI menu sends", () => {
    it("carries the source of mermaid, math and chart blocks, so the model can see them", async () => {
        const spec = stringifyChartSpec(sampleChartSpec("bar"));
        const markdown = await sentText([
            { type: "paragraph", content: text("Вступ") },
            { type: "mermaid", props: { source: MERMAID } },
            { type: "math", props: { source: TEX } },
            { type: "chart", props: { spec } },
        ]);

        expect(markdown).toContain(`\`\`\`mermaid\n${MERMAID}\n\`\`\``);
        expect(markdown).toContain(`\`\`\`math\n${TEX}\n\`\`\``);
        expect(markdown).toContain(`\`\`\`chart\n${spec}\n\`\`\``);
    });
});

describe("keepsSourceBlocks: Замінити must not drop a chart, mermaid or math source", () => {
    const selected: CoreBlock[] = [
        { type: "paragraph", content: text("Старий абзац") },
        { type: "mermaid", props: { source: MERMAID } },
    ];

    it("accepts an answer that rewrites the text and keeps the diagram unchanged", async () => {
        const reply = await replyBlocks(`Новий абзац.\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\``);
        expect(keepsSourceBlocks(selected, reply)).toBe(true);
    });

    it("refuses an answer that drops the diagram", async () => {
        expect(keepsSourceBlocks(selected, await replyBlocks("Новий абзац."))).toBe(false);
    });

    it("refuses an answer that changes the diagram source", async () => {
        const reply = await replyBlocks("```mermaid\nflowchart TD\n    A[Старт] --> C[Кінець]\n```");
        expect(keepsSourceBlocks(selected, reply)).toBe(false);
    });

    it("refuses an answer that changes a formula", async () => {
        const reply = await replyBlocks("```math\n\\int_0^1 x^3\\,dx\n```");
        expect(keepsSourceBlocks([{ type: "math", props: { source: TEX } }], reply)).toBe(false);
    });

    it("refuses an answer that changes a chart spec", async () => {
        const spec = stringifyChartSpec(sampleChartSpec("bar"));
        const edited = stringifyChartSpec({ ...sampleChartSpec("bar"), title: "Інший заголовок" });
        const reply = await replyBlocks(`\`\`\`chart\n${edited}\n\`\`\``);
        expect(keepsSourceBlocks([{ type: "chart", props: { spec } }], reply)).toBe(false);
    });

    it("accepts an answer that adds a new diagram beside the kept one", async () => {
        const reply = await replyBlocks(`\`\`\`mermaid\n${MERMAID}\n\`\`\`\n\n\`\`\`mermaid\ngraph LR\n    X --> Y\n\`\`\``);
        expect(keepsSourceBlocks(selected, reply)).toBe(true);
    });

    it("finds a source block nested under another block", async () => {
        const nested: CoreBlock[] = [
            { type: "bulletListItem", content: text("Пункт"), children: [{ type: "mermaid", props: { source: MERMAID } }] },
        ];
        expect(keepsSourceBlocks(nested, await replyBlocks("- Пункт"))).toBe(false);
        expect(keepsSourceBlocks(nested, await replyBlocks(`- Пункт\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\``))).toBe(true);
    });

    it("needs nothing from text blocks: a replacement of plain text may replace them", () => {
        expect(keepsSourceBlocks([{ type: "paragraph" }, { type: "heading" }], [])).toBe(true);
    });

    it("does not read block types named like object prototype keys as source blocks", () => {
        expect(keepsSourceBlocks([{ type: "constructor" }, { type: "toString" }], [])).toBe(true);
    });
});

import { describe, expect, it } from "vitest";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { fromCoreBlocks, prepareForMarkdown, tidyCalloutMarkdown, type CoreBlock } from "../../web/src/editor/markdown-core.js";
import { kpiFence, kpiSpecSchema } from "../src/content/kpi.js";

/*
 * Key indicators in Markdown: the editor's kpi block becomes a ```kpi fence, and a fence that holds a valid spec reads back
 * as the block. The conversion is the one the browser runs (markdown-core.ts), so the server and the editor agree.
 */
const editor = ServerBlockNoteEditor.create();

const SPEC = '{\n  "items": [\n    { "label": "Нових клієнтів", "value": "128", "delta": "+12 %", "trend": "up", "goodWhen": "up" }\n  ]\n}';

const kpiBlock = (spec: string): CoreBlock => ({ id: "kpi-1", type: "kpi", props: { spec }, content: undefined });

async function toMarkdown(blocks: CoreBlock[]): Promise<string> {
    const prepared = prepareForMarkdown(blocks);
    return tidyCalloutMarkdown(await editor.blocksToMarkdownLossy(prepared as unknown as Parameters<typeof editor.blocksToMarkdownLossy>[0]));
}

async function fromMarkdown(markdown: string): Promise<CoreBlock[]> {
    const parsed = (await editor.tryParseMarkdownToBlocks(markdown)) as unknown as CoreBlock[];
    return fromCoreBlocks(parsed);
}

describe("kpi blocks in Markdown", () => {
    it("write a kpi fence and read it back as a kpi block with the same spec", async () => {
        const markdown = await toMarkdown([kpiBlock(SPEC)]);
        expect(markdown).toContain("```kpi\n" + SPEC + "\n```");
        const blocks = await fromMarkdown(markdown);
        expect(blocks).toHaveLength(1);
        expect(blocks[0].type).toBe("kpi");
        expect(blocks[0].props).toEqual({ spec: SPEC });
    });

    it("keep the Markdown the same after a second round trip", async () => {
        const first = await toMarkdown([kpiBlock(SPEC)]);
        const second = await toMarkdown(await fromMarkdown(first));
        expect(second).toBe(first);
    });

    it("read an agent's fence as a kpi block", async () => {
        const fence = kpiFence(kpiSpecSchema.parse({ items: [{ label: "Витрати", value: "1,24", unit: "млн грн", trend: "up", goodWhen: "down" }] }));
        const blocks = await fromMarkdown(`## Звіт\n\n${fence}\n`);
        const kpi = blocks.find((block) => block.type === "kpi");
        expect(kpi).toBeDefined();
        expect(JSON.parse(String(kpi!.props!.spec)).items[0]).toEqual({ label: "Витрати", value: "1,24", unit: "млн грн", trend: "up", goodWhen: "down" });
    });

    it("keep a kpi fence that is not a valid spec as a code block, with its text", async () => {
        const blocks = await fromMarkdown('```kpi\n{ "items": [] }\n```');
        expect(blocks[0].type).toBe("codeBlock");
        expect(blocks[0].props?.language).toBe("kpi");
    });
});

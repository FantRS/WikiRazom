/**
 * Editor Markdown bridge: custom blocks (chart, mermaid, math, callout, collapsible) -> Markdown -> custom blocks.
 *
 * The conversion lives in web/src/editor/markdown-core.ts and markdown.ts and runs here, with the editor's own save
 * function, through the same serializer that the browser uses for stored content (ServerBlockNoteEditor from
 * @blocknote/server-util). Every element must survive a round trip,
 * unknown fences and markers must stay as they are, and a malformed chart must stay a code block so no text is lost.
 */
import { describe, expect, it } from "vitest";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import {
    fromCoreBlocks,
    renameLeadingTitle,
    restoreLeadingTitle,
    splitLeadingTitle,
    tidyCalloutMarkdown,
    type CoreBlock,
} from "../../web/src/editor/markdown-core.js";
import { toMarkdown as editorToMarkdown } from "../../web/src/editor/markdown.js";
import { CHART_TYPES, parseChartSpec, sampleChartSpec, stringifyChartSpec, type ChartSpec, type ChartType } from "../../web/src/editor/chartSpec.js";
import { chartProblem, chartSpecSchema } from "../src/content/chart.js";
import {
    bubbleRows,
    categoryRows,
    compositeAxes,
    formatNumber,
    funnelRows,
    funnelStages,
    heatmapCells,
    legendFor,
    niceTicks,
    roundCells,
    scatterSeries,
    uniqueNames,
    valueDomain,
    valueScale,
} from "../../web/src/editor/charts/chartModel.js";
import { normalizeMarkdown } from "../src/markdown.js";

const editor = ServerBlockNoteEditor.create();

/** The save path of the web editor: custom blocks -> code fences and quotes -> flatten -> Markdown -> alert tidy. */
async function toMarkdown(blocks: CoreBlock[]): Promise<string> {
    return editor._withJSDOM(async () => editorToMarkdown(editor.editor, blocks));
}

/** The load path of the web editor: Markdown -> parser blocks -> custom blocks. */
async function fromMarkdown(markdown: string): Promise<CoreBlock[]> {
    const parsed = await editor.tryParseMarkdownToBlocks(markdown);
    return fromCoreBlocks(parsed as unknown as CoreBlock[]);
}

async function roundTrip(blocks: CoreBlock[]): Promise<CoreBlock[]> {
    return fromMarkdown(await toMarkdown(blocks));
}

function text(value: string) {
    return [{ type: "text", text: value, styles: {} }];
}

/** Comparable shape: type, the props that carry custom data, plain text, and nested children. */
interface Shape {
    type: string;
    props?: Record<string, unknown>;
    text?: string;
    children: Shape[];
}

const CUSTOM_PROPS = ["spec", "source", "type"];

function plain(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((node: { text?: unknown; content?: unknown }) => (typeof node.text === "string" ? node.text : plain(node.content))).join("");
}

function shape(blocks: readonly CoreBlock[]): Shape[] {
    return blocks.map((block) => {
        const custom = ["chart", "mermaid", "math", "callout", "codeBlock"].includes(block.type);
        const props = custom ? Object.fromEntries(Object.entries(block.props ?? {}).filter(([key]) => CUSTOM_PROPS.includes(key) || key === "language")) : undefined;
        return {
            type: block.type,
            ...(props ? { props } : {}),
            ...(block.content !== undefined && block.type !== "chart" && block.type !== "mermaid" && block.type !== "math" ? { text: plain(block.content) } : {}),
            children: shape(block.children ?? []),
        };
    });
}

describe("chart block", () => {
    it.each(CHART_TYPES)("round trips a %s chart with its spec", async (type) => {
        const spec = stringifyChartSpec(sampleChartSpec(type));
        const markdown = await toMarkdown([{ type: "chart", props: { spec } }]);

        expect(markdown).toContain("```chart\n");
        const [block] = await roundTrip([{ type: "chart", props: { spec } }]);
        expect(block).toEqual({ type: "chart", props: { spec } });
    });

    it("writes the spec as a chart fence that the browser's parser reads back as valid JSON", async () => {
        const spec = stringifyChartSpec(sampleChartSpec("line"));
        const markdown = await toMarkdown([{ type: "chart", props: { spec } }]);
        const fenced = /```chart\n([\s\S]*?)\n```/.exec(markdown);

        expect(fenced).not.toBeNull();
        expect(parseChartSpec(fenced?.[1] ?? "").ok).toBe(true);
    });

    it("keeps a malformed chart as a code block with its text (never lost)", async () => {
        const malformed = ["{bad json", "[1, 2, 3]", '{"type":"pie2","series":[]}', '{"type":"bar","series":"none"}', '{"type":"bar","series":[{"values":["x"]}]}'];

        for (const source of malformed) {
            const [block] = await roundTrip([{ type: "codeBlock", props: { language: "chart" }, content: source }]);
            expect(block.type).toBe("codeBlock");
            expect(block.props?.language).toBe("chart");
            expect(plain(block.content)).toBe(source);
        }
    });

    it("keeps a chart fence with an empty body as a code block", async () => {
        const [block] = await roundTrip([{ type: "codeBlock", props: { language: "chart" }, content: "" }]);

        expect(block.type).toBe("codeBlock");
        expect(plain(block.content)).toBe("");
    });

    /** The sample of a type with the options that type reads, so the round trip covers every field the editor writes. */
    function richChartSpec(type: ChartType): ChartSpec {
        const base: ChartSpec = { ...sampleChartSpec(type), height: 360, legend: true };
        const lines = [{ y: 150, label: "План" }, { y: 90 }];
        switch (type) {
            case "bar":
                return { ...base, horizontal: true, showValues: true, referenceLines: lines, yMin: 0, yMax: 250 };
            case "line":
                return { ...base, curve: "monotone", showValues: true, referenceLines: lines };
            case "area":
                return { ...base, percent: true, curve: "step" };
            case "pie":
            case "donut":
                return { ...base, showValues: true };
            case "scatter":
                return { ...base, referenceLines: lines, yMin: 0 };
            case "composite":
                return {
                    ...base,
                    curve: "monotone",
                    showValues: true,
                    referenceLines: lines,
                    series: base.series.map((item, index) => (index === 1 ? { ...item, axis: "right", unit: "%" } : { ...item, unit: "тис. грн" })),
                };
            case "sparkline":
                return { ...base, curve: "step", height: undefined };
            default:
                return base;
        }
    }

    it.each(CHART_TYPES)("round trips every option of a %s chart; normalization leaves its Markdown unchanged", async (type) => {
        const spec = stringifyChartSpec(richChartSpec(type));
        expect(parseChartSpec(spec).ok).toBe(true);
        expect(chartProblem(JSON.parse(spec))).toBeNull();

        // The save path ends with the serializer and then normalizeMarkdown (the server's canonical form). Normalization
        // only trims the trailing blank line; the fence must come out byte for byte, and read back as the same block.
        const normalized = await normalizeMarkdown(await toMarkdown([{ type: "chart", props: { spec } }]));
        expect(await normalizeMarkdown(normalized)).toBe(normalized);
        expect(normalized).toContain("```chart\n" + spec + "\n```");
        expect(await fromMarkdown(normalized)).toEqual([{ type: "chart", props: { spec } }]);
    });

    it.each([
        ["bubble with one series", { type: "bubble", labels: ["1", "2"], series: [{ name: "y", values: [1, 2] }] }],
        ["radar with two axes", { type: "radar", labels: ["a", "b"], series: [{ name: "s", values: [1, 2] }] }],
        ["funnel with a negative value", { type: "funnel", labels: ["a", "b"], series: [{ name: "s", values: [5, -1] }] }],
        ["composite with an unknown series type", { type: "composite", labels: ["a"], series: [{ name: "s", values: [1], type: "scatter" }] }],
        ["a line with an unknown curve", { type: "line", labels: ["a"], series: [{ name: "s", values: [1] }], curve: "wavy" }],
        ["a reference line without y", { type: "bar", labels: ["a"], series: [{ name: "s", values: [1] }], referenceLines: [{ label: "План" }] }],
        ["a series axis other than left or right", { type: "composite", labels: ["a"], series: [{ name: "s", values: [1], axis: "top" }] }],
    ])("keeps %s as a code block with its text (never lost)", async (_name, spec) => {
        const source = JSON.stringify(spec);
        const [block] = await roundTrip([{ type: "codeBlock", props: { language: "chart" }, content: source }]);

        expect(block.type).toBe("codeBlock");
        expect(plain(block.content)).toBe(source);
    });

    it("rejects non-finite numbers in the chart schema", () => {
        expect(chartSpecSchema.safeParse({ type: "bar", labels: ["a"], series: [{ name: "s", values: [Infinity] }] }).success).toBe(false);
        expect(chartSpecSchema.safeParse({ type: "bar", labels: ["a"], series: [{ name: "s", values: [1] }], referenceLines: [{ y: NaN }] }).success).toBe(false);
    });
});

describe("mermaid block", () => {
    it("round trips a multi-line diagram source, arrows and quotes included", async () => {
        const source = 'flowchart TD\n    A["Старт"] --> B{Чи є дані?}\n    B -- так --> C[Звіт]\n    B -- ні --> D((Кінець))';
        const input: CoreBlock[] = [{ type: "mermaid", props: { source } }];

        const markdown = await toMarkdown(input);
        expect(markdown).toContain("```mermaid\nflowchart TD");
        expect(await roundTrip(input)).toEqual([{ type: "mermaid", props: { source } }]);
    });

    it("round trips a diagram that starts with a sequence keyword", async () => {
        const source = "sequenceDiagram\n    Клієнт->>Сервер: запит\n    Сервер-->>Клієнт: відповідь";
        expect(await roundTrip([{ type: "mermaid", props: { source } }])).toEqual([{ type: "mermaid", props: { source } }]);
    });
});

describe("math block", () => {
    it("round trips TeX with backslashes and braces unchanged", async () => {
        const source = "\\int_0^1 x^2\\,dx = \\frac{1}{3}";
        const input: CoreBlock[] = [{ type: "math", props: { source } }];

        expect((await toMarkdown(input))).toContain("```math\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n```");
        expect(await roundTrip(input)).toEqual([{ type: "math", props: { source } }]);
    });
});

describe("callout block", () => {
    const types = ["note", "tip", "important", "warning", "caution"] as const;
    const markers = { note: "NOTE", tip: "TIP", important: "IMPORTANT", warning: "WARNING", caution: "CAUTION" };

    it.each(types)("writes a GitHub %s alert and reads it back as a callout", async (type) => {
        const input: CoreBlock[] = [{ type: "callout", props: { type }, content: text("Перший рядок\nДругий рядок") }];

        const markdown = await toMarkdown(input);
        expect(markdown).toBe(`> [!${markers[type]}]\n> Перший рядок\n> Другий рядок\n`);
        expect(await roundTrip(input)).toEqual([
            { type: "callout", props: { type }, content: text("Перший рядок\nДругий рядок") },
        ]);
    });

    it("keeps inline styles of the body", async () => {
        const content = [
            { type: "text", text: "Звичайний ", styles: {} },
            { type: "text", text: "жирний", styles: { bold: true } },
        ];
        const [block] = await roundTrip([{ type: "callout", props: { type: "warning" }, content }]);

        expect(block.type).toBe("callout");
        expect(block.props).toEqual({ type: "warning" });
        expect(block.content).toEqual(content);
    });

    it("round trips an empty callout", async () => {
        const [block] = await roundTrip([{ type: "callout", props: { type: "tip" }, content: [] }]);

        expect(block).toEqual({ type: "callout", props: { type: "tip" }, content: [] });
    });

    it("reads a [!TYPE] quote written by hand, including one without a line break after the marker", async () => {
        const blocks = await fromMarkdown("> [!IMPORTANT] Не забудьте зберегти\n> другий рядок\n");

        expect(blocks).toHaveLength(1);
        expect(blocks[0].type).toBe("callout");
        expect(blocks[0].props).toEqual({ type: "important" });
        expect(plain(blocks[0].content)).toBe("Не забудьте зберегти\nдругий рядок");
    });

    it("keeps an ordinary quote and an unknown marker as quotes", async () => {
        const blocks = await fromMarkdown("> Звичайна цитата\n\n> [!FOO] невідомий тип\n");

        expect(blocks.map((block) => block.type)).toEqual(["quote", "quote"]);
    });
});

describe("unknown languages and markers stay untouched", () => {
    it("keeps python, json and plain fences as code blocks with their language and text", async () => {
        const markdown = "```python\nprint('hi')\n```\n\n```json\n{\"a\": 1}\n```\n\n```\nplain\n```\n";
        const blocks = await fromMarkdown(markdown);

        expect(blocks.map((block) => block.props?.language)).toEqual(["python", "json", "text"]);
        expect(blocks.map((block) => block.type)).toEqual(["codeBlock", "codeBlock", "codeBlock"]);
        expect(blocks.map((block) => plain(block.content))).toEqual(["print('hi')", '{"a": 1}', "plain"]);
    });

    it("writes those code blocks back without changing their fence", async () => {
        const blocks: CoreBlock[] = [{ type: "codeBlock", props: { language: "python" }, content: "x = 1" }];

        expect(await toMarkdown(blocks)).toBe("```python\nx = 1\n```\n");
    });
});

describe("whole document", () => {
    it("keeps every element, its order and its text in one document", async () => {
        const blocks: CoreBlock[] = [
            { type: "paragraph", content: text("Вступ") },
            { type: "heading", props: { level: 2 }, content: text("Дані") },
            { type: "chart", props: { spec: stringifyChartSpec(sampleChartSpec("donut")) } },
            { type: "callout", props: { type: "note" }, content: text("Дані оновлюються щодня") },
            { type: "mermaid", props: { source: "flowchart LR\n    A --> B" } },
            { type: "math", props: { source: "E = mc^2" } },
            { type: "bulletListItem", content: text("Пункт"), children: [{ type: "bulletListItem", content: text("Вкладений") }] },
            { type: "codeBlock", props: { language: "chart" }, content: "{ broken" },
        ];

        const reopened = await roundTrip(blocks);

        expect(reopened.map((block) => block.type)).toEqual([
            "paragraph",
            "heading",
            "chart",
            "callout",
            "mermaid",
            "math",
            "bulletListItem",
            "codeBlock",
        ]);
        expect(shape(reopened)).toEqual(
            shape([
                blocks[0],
                blocks[1],
                blocks[2],
                blocks[3],
                blocks[4],
                blocks[5],
                blocks[6],
                blocks[7],
            ]),
        );
    });

    it("reaches a fixed point: a second save gives the same Markdown", async () => {
        const blocks: CoreBlock[] = [
            { type: "callout", props: { type: "caution" }, content: text("Рядок 1\nРядок 2") },
            { type: "chart", props: { spec: stringifyChartSpec(sampleChartSpec("pie")) } },
        ];
        const first = await toMarkdown(blocks);
        const second = await toMarkdown(await fromMarkdown(first));

        expect(second).toBe(first);
    });

    it("moves a callout nested under a paragraph to the same level, as Markdown has no deeper nesting for it", async () => {
        const blocks: CoreBlock[] = [
            { type: "paragraph", content: text("Батько"), children: [{ type: "callout", props: { type: "tip" }, content: text("Порада") }] },
        ];
        const reopened = await roundTrip(blocks);

        expect(reopened.map((block) => block.type)).toEqual(["paragraph", "callout"]);
        expect(plain(reopened[1].content)).toBe("Порада");
    });
});

describe("collapsible block", () => {
    const styled = (value: string, styles: Record<string, boolean>) => [{ type: "text", text: value, styles }];
    const toggle = (title: unknown, children: CoreBlock[] = []): CoreBlock => ({ type: "toggleListItem", content: title, children });

    it("is written as <details> with the title in <summary> and the body as Markdown", async () => {
        const markdown = await toMarkdown([
            { type: "paragraph", content: text("Перед") },
            toggle(text("Як отримати доступ"), [
                { type: "paragraph", content: text("Напишіть адміністратору.") },
                { type: "bulletListItem", content: text("пункт") },
            ]),
            { type: "paragraph", content: text("Після") },
        ]);

        expect(markdown).toBe("Перед\n\n<details>\n<summary>Як отримати доступ</summary>\n\nНапишіть адміністратору.\n\n* пункт\n\n</details>\n\nПісля\n");
    });

    it("keeps its title, every kind of body block and nested collapsible blocks through a round trip", async () => {
        const title = [
            ...text("A & B <x> "),
            ...styled("жирний", { bold: true }),
            ...text(" "),
            ...styled("код", { code: true }),
            ...text(" "),
            { type: "link", href: 'https://example.com/?a=1&b="2"', content: styled("лінк", { italic: true }) },
        ];
        const blocks: CoreBlock[] = [
            toggle(title, [
                { type: "paragraph", content: text("Тіло") },
                { type: "numberedListItem", content: text("перший") },
                { type: "callout", props: { type: "warning" }, content: text("Обережно") },
                { type: "chart", props: { spec: stringifyChartSpec(sampleChartSpec("bar")) } },
                { type: "codeBlock", props: { language: "html" }, content: "<details>\n</details>" },
                toggle(text("Вкладена"), [{ type: "heading", props: { level: 3 }, content: text("Підзаголовок") }]),
            ]),
            toggle(text("Порожня")),
        ];

        const reopened = await roundTrip(blocks);

        expect(shape(reopened)).toEqual(shape(blocks));
        expect(reopened[0].content).toEqual([
            { type: "text", text: "A & B <x> ", styles: {} },
            { type: "text", text: "жирний", styles: { bold: true } },
            { type: "text", text: " ", styles: {} },
            { type: "text", text: "код", styles: { code: true } },
            { type: "text", text: " ", styles: {} },
            { type: "link", href: 'https://example.com/?a=1&b="2"', content: [{ type: "text", text: "лінк", styles: { italic: true } }] },
        ]);
    });

    it("reaches a fixed point, and the server's normalization leaves the editor's text as it is", async () => {
        const first = await toMarkdown([
            toggle(text("Розділ"), [
                { type: "callout", props: { type: "note" }, content: text("Рядок 1\nРядок 2") },
                toggle(styled("Глибше", { bold: true }), [{ type: "paragraph", content: text("текст") }]),
            ]),
            { type: "numberedListItem", content: text("один") },
        ]);

        expect(await toMarkdown(await fromMarkdown(first))).toBe(first);
        expect(await normalizeMarkdown(first)).toBe(first.trimEnd());
    });

    it("keeps its body when it sits under a list item, lifting it out like any other non-list child", async () => {
        const reopened = await roundTrip([{ type: "bulletListItem", content: text("пункт"), children: [toggle(text("Деталі"), [{ type: "paragraph", content: text("сховане") }])] }]);

        expect(shape(reopened)).toEqual(shape([{ type: "bulletListItem", content: text("пункт") }, toggle(text("Деталі"), [{ type: "paragraph", content: text("сховане") }])]));
    });

    it("normalizes hand-written variants to the canonical form, and leaves the tags inside fenced code alone", async () => {
        const canonical = "<details>\n<summary>Заголовок</summary>\n\nТіло\n\n</details>";
        expect(await normalizeMarkdown("<details><summary>Заголовок</summary>\nТіло\n</details>")).toBe(canonical);
        expect(await normalizeMarkdown('<details open>\n  <summary>Заголовок</summary>\n\nТіло\n\n</details>\n')).toBe(canonical);
        expect(await normalizeMarkdown(canonical)).toBe(canonical);

        const fenced = "```html\n<details>\n<summary>x</summary>\n</details>\n```";
        expect(await normalizeMarkdown(fenced)).toBe(fenced);
    });
});

describe("tidyCalloutMarkdown", () => {
    it("removes the hard-break backslash only from alert quotes", () => {
        const input = "> [!NOTE]\\\n> Рядок\\\n> другий\n\nТекст\\\nзалишається\n\n> звичайна\\\n> цитата\n";
        const expected = "> [!NOTE]\n> Рядок\n> другий\n\nТекст\\\nзалишається\n\n> звичайна\\\n> цитата\n";

        expect(tidyCalloutMarkdown(input)).toBe(expected);
    });
});

describe("leading title heading (edit mode)", () => {
    const heading = (level: number, value: string): CoreBlock => ({ type: "heading", props: { level }, content: text(value) });

    it("takes a leading level-1 heading that repeats the title out of the document", () => {
        const blocks: CoreBlock[] = [heading(1, "Назва сторінки"), { type: "paragraph", content: text("Текст") }];
        const split = splitLeadingTitle(blocks, "  назва СТОРІНКИ ");

        expect(split.heading).toEqual(blocks[0]);
        expect(split.blocks).toEqual([blocks[1]]);
    });

    it("keeps a heading that does not repeat the title, a level other than 1, or a heading that is not first", () => {
        const other = [heading(1, "Інша назва"), { type: "paragraph", content: text("Текст") }];
        const level2 = [heading(2, "Назва"), { type: "paragraph", content: text("Текст") }];
        const second = [{ type: "paragraph", content: text("Вступ") }, heading(1, "Назва")];

        for (const blocks of [other, level2, second]) {
            const split = splitLeadingTitle(blocks, "Назва");
            expect(split.heading).toBeNull();
            expect(split.blocks).toEqual(blocks);
        }
        expect(splitLeadingTitle([heading(1, "Назва")], undefined).heading).toBeNull();
    });

    it("does not change the input", () => {
        const blocks: CoreBlock[] = [heading(1, "Назва"), { type: "paragraph", content: text("Текст") }];
        const snapshot = JSON.stringify(blocks);
        splitLeadingTitle(blocks, "Назва");
        restoreLeadingTitle(blocks, heading(1, "Назва"));

        expect(JSON.stringify(blocks)).toBe(snapshot);
    });

    it("puts the heading back in front of the body; an empty body keeps only the heading", () => {
        const body: CoreBlock[] = [{ type: "paragraph", content: text("Текст") }];
        const title = heading(1, "Назва");

        expect(restoreLeadingTitle(body, title)).toEqual([title, ...body]);
        expect(restoreLeadingTitle([{ type: "paragraph", content: [] }], title)).toEqual([title]);
        expect(restoreLeadingTitle([], title)).toEqual([title]);
        expect(restoreLeadingTitle(body, null)).toEqual(body);
    });

    it("stores an unchanged page with its heading exactly as before the split", async () => {
        const blocks: CoreBlock[] = [
            heading(1, "Назва сторінки"),
            { type: "paragraph", content: text("Вступ") },
            { type: "bulletListItem", content: text("Пункт") },
            { type: "codeBlock", props: { language: "ts" }, content: "const a = 1;" },
        ];
        const split = splitLeadingTitle(blocks, "Назва сторінки");
        const restored = restoreLeadingTitle(split.blocks, split.heading);

        expect(await toMarkdown(restored)).toBe(await toMarkdown(blocks));
        expect(await toMarkdown(restored)).toMatch(/^# Назва сторінки\n/);
    });

    it("stores a page that was only its heading as only its heading", async () => {
        const blocks: CoreBlock[] = [heading(1, "Назва")];
        const split = splitLeadingTitle(blocks, "Назва");
        const placeholder: CoreBlock[] = split.blocks.length ? split.blocks : [{ type: "paragraph", content: [] }];

        expect(await toMarkdown(restoreLeadingTitle(placeholder, split.heading))).toBe(await toMarkdown(blocks));
    });

    it("renames the leading heading when the title changed, so the saved page starts with the new title only", async () => {
        const blocks: CoreBlock[] = [heading(1, "Q2 plan"), { type: "paragraph", content: text("Текст") }];
        const split = splitLeadingTitle(blocks, "Q2 plan");
        const restored = restoreLeadingTitle(split.blocks, renameLeadingTitle(split.heading, "Q2 plan", "Q3 plan"));

        const markdown = await toMarkdown(restored);
        expect(markdown).toMatch(/^# Q3 plan\n/);
        expect(markdown).not.toContain("Q2 plan");
        // Opening the saved page with its new title (read mode) splits the heading off again, so only one title shows.
        const reopened = await roundTrip(restored);
        const reopenedSplit = splitLeadingTitle(reopened, "Q3 plan");
        expect(reopenedSplit.heading?.type).toBe("heading");
        expect(reopenedSplit.blocks.map((block) => block.type)).toEqual(["paragraph"]);
    });

    it("renames the heading text only, keeping its level and id; the input is not changed", () => {
        const original: CoreBlock = { ...heading(1, "Q2 plan"), id: "h1" };
        const snapshot = JSON.stringify(original);

        expect(renameLeadingTitle(original, "Q2 plan", "  Q3 plan ")).toEqual({ id: "h1", type: "heading", props: { level: 1 }, content: text("Q3 plan") });
        expect(JSON.stringify(original)).toBe(snapshot);
    });

    it("keeps the heading as written when the title did not change, and when the title is empty or missing", () => {
        const written = heading(1, "Назва сторінки");

        expect(renameLeadingTitle(written, "назва СТОРІНКИ", "  назва СТОРІНКИ ")).toBe(written);
        expect(renameLeadingTitle(written, "назва СТОРІНКИ", "")).toBe(written);
        expect(renameLeadingTitle(written, "назва СТОРІНКИ", undefined)).toBe(written);
        expect(renameLeadingTitle(null, "Назва", "Інша назва")).toBeNull();
    });
});

describe("chart data model", () => {
    it("gives every sample spec a valid agent schema (MCP insert_chart accepts what the editor creates)", () => {
        for (const type of CHART_TYPES) {
            expect(chartSpecSchema.safeParse(sampleChartSpec(type)).success, type).toBe(true);
        }
    });

    it("makes repeated names unique for labels and matrix rows", () => {
        expect(uniqueNames(["Пн", "Вт", "Пн"])).toEqual(["Пн", "Вт", "Пн (2)"]);
        const spec: ChartSpec = { type: "heatmap", labels: ["a", "a"], series: [{ name: "r", values: [1, null] }, { name: "r", values: [2, 3] }] };
        const { xNames, yNames, cells } = heatmapCells(spec);
        expect(xNames).toEqual(["a", "a (2)"]);
        expect(yNames).toEqual(["r", "r (2)"]);
        expect(cells).toHaveLength(4);
        expect(cells[1]).toEqual({ x: "a (2)", y: "r", value: null });
    });

    it("skips points without a value in bubble and scatter charts", () => {
        const bubble: ChartSpec = { type: "bubble", labels: ["2", "4", "x"], series: [{ name: "y", values: [1, null, 3] }, { name: "z", values: [5, 6, -1] }] };
        expect(bubbleRows(bubble)).toEqual([{ x: 2, y: 1, z: 5 }]);
        const scatter: ChartSpec = { type: "scatter", labels: ["2", "4"], series: [{ name: "s", values: [null, 3] }] };
        expect(scatterSeries(scatter)[0].data).toEqual([{ x: 4, y: 3 }]);
    });

    it("shares round segments by the first series and draws negative values as zero", () => {
        const { cells, total } = roundCells(sampleChartSpec("donut"));
        expect(total).toBe(100);
        expect(cells[0].fraction).toBeCloseTo(0.45);
        const funnel: ChartSpec = { type: "funnel", labels: ["a", "b"], series: [{ name: "s", values: [5, -1] }] };
        expect(roundCells(funnel).cells.map((cell) => cell.value)).toEqual([5, 0]);
    });

    it("rows of category charts keep one key per series and null for gaps", () => {
        const rows = categoryRows({ type: "line", labels: ["Січ", "Лют"], series: [{ name: "a", values: [1, null] }, { name: "a", values: [2, 3] }] });
        expect(rows).toEqual([
            { label: "Січ", s0: 1, s1: 2 },
            { label: "Лют", s0: null, s1: 3 },
        ]);
    });

    it("formats numbers in Ukrainian style with at most two decimals", () => {
        expect(formatNumber(1234.5).replace(/\s/g, " ")).toBe("1 234,5");
        expect(formatNumber(0.126)).toBe("0,13");
        expect(valueDomain({ type: "bar", labels: ["a"], series: [] })).toBeUndefined();
    });
});

describe("chart scales, legends and composite axes", () => {
    it("picks nice ticks of 4 to 6 steps (1, 2, 2.5 or 5 times a power of ten)", () => {
        expect(niceTicks(42, 63)).toEqual([40, 45, 50, 55, 60, 65]);
        expect(niceTicks(0, 80)).toEqual([0, 20, 40, 60, 80]);
        expect(niceTicks(0, 7)).toEqual([0, 2, 4, 6, 8]);
        for (const [low, high] of [[0.3, 0.9], [1200, 4800], [-15, 22], [7, 7]]) {
            const ticks = niceTicks(low, high);
            expect(ticks.length, `${low}..${high}`).toBeGreaterThanOrEqual(2);
            expect(ticks.length, `${low}..${high}`).toBeLessThanOrEqual(6);
        }
    });

    it("keeps a zero baseline for bars and pads lines around their values", () => {
        expect(valueScale([120, 80], { includeZero: true })).toEqual({ domain: [0, 125], ticks: [0, 25, 50, 75, 100, 125] });
        expect(valueScale([42, 63], { includeZero: false })).toEqual({ domain: [40, 65], ticks: [40, 45, 50, 55, 60, 65] });
        expect(valueScale([42, 63], { includeZero: false, yMin: 0, yMax: 100 }).domain).toEqual([0, 100]);
    });

    it("puts a line on the right axis only when its scale is far from the bars, or when the series says so", () => {
        const spec = {
            type: "composite" as const,
            labels: ["a", "b"],
            series: [
                { name: "Продажі", values: [120, 135], type: "bar" as const },
                { name: "План", values: [130, 140], type: "line" as const },
                { name: "Конверсія", values: [2, 2.5], type: "line" as const },
                { name: "Ліміт", values: [100, 100], type: "line" as const, axis: "left" as const },
            ],
        };
        expect(compositeAxes(spec)).toEqual(["left", "left", "right", "left"]);
    });

    it("lays funnel stages out as bands with labels in the right fifth, and lists them when narrow", () => {
        const stages = funnelStages({ type: "funnel", labels: ["Відгуки", "Кошик"], series: [{ name: "s", values: [480, 120] }] });
        expect(stages[1].conversion).toBeCloseTo(0.25);
        const [first] = funnelRows(stages, 800, 300, true);
        expect(first.labelLeft).toBe(656);
        expect(first.labelWidth).toBe(144);
        expect(first.height).toBeCloseTo(148.5);
        expect(legendFor({ type: "funnel", labels: ["a"], series: [{ name: "s", values: [1] }] }, 900)).toBeNull();
        expect(legendFor({ type: "funnel", labels: ["a", "b"], series: [{ name: "s", values: [4, 2] }] }, 400)?.items[1].value).toBe("2 · 50%");
    });

    it("gives one legend per chart: segments with value and share, the heatmap scale, none for a sparkline", () => {
        const donut = legendFor(sampleChartSpec("donut"), 600);
        expect(donut?.items[0]).toMatchObject({ label: "Продукт A", value: "45 · 45%" });
        expect(legendFor(sampleChartSpec("heatmap"), 600)?.scale?.from).toBe("Менше");
        expect(legendFor(sampleChartSpec("sparkline"), 600)).toBeNull();
    });
});

import { describe, expect, it } from "vitest";
import { KPI_LIMITS, kpiFence, kpiProblem, kpiSpecSchema } from "../src/content/kpi.js";
import { kpiSearchText, markdownToPlain } from "../src/search/text.js";

const good = { items: [{ label: "Нових клієнтів", value: "128", delta: "+12 %", trend: "up", goodWhen: "up", caption: "за місяць" }] };

describe("kpiSpecSchema: the rules an agent's indicators must follow", () => {
    it("accepts one to four indicators", () => {
        expect(kpiSpecSchema.safeParse(good).success).toBe(true);
        expect(kpiSpecSchema.safeParse({ items: [good.items[0], good.items[0], good.items[0], good.items[0]] }).success).toBe(true);
        expect(kpiSpecSchema.safeParse({ items: [] }).success).toBe(false);
        expect(kpiSpecSchema.safeParse({ items: [good.items[0], good.items[0], good.items[0], good.items[0], good.items[0]] }).success).toBe(false);
    });

    it("reads a number value as text and trims text", () => {
        const parsed = kpiSpecSchema.parse({ items: [{ label: " Дохід ", value: 42 }] });
        expect(parsed.items[0]).toEqual({ label: "Дохід", value: "42" });
    });

    it("refuses a missing label and a value over its limit", () => {
        expect(kpiSpecSchema.safeParse({ items: [{ value: "1" }] }).success).toBe(false);
        expect(kpiSpecSchema.safeParse({ items: [{ label: "x", value: "1".repeat(KPI_LIMITS.value + 1) }] }).success).toBe(false);
    });
});

describe("kpiFence: the block an agent gets", () => {
    it("writes the fence with the editor's key order and no empty optional keys", () => {
        const spec = kpiSpecSchema.parse({ items: [{ label: "A", value: "1", caption: "c", goodWhen: "down", trend: "up", delta: "+1", unit: "%" }, { label: "B", value: "2" }] });
        expect(kpiFence(spec)).toBe(
            [
                "```kpi",
                "{",
                '  "items": [',
                "    {",
                '      "label": "A",',
                '      "value": "1",',
                '      "unit": "%",',
                '      "delta": "+1",',
                '      "trend": "up",',
                '      "goodWhen": "down",',
                '      "caption": "c"',
                "    },",
                "    {",
                '      "label": "B",',
                '      "value": "2"',
                "    }",
                "  ]",
                "}",
                "```",
            ].join("\n"),
        );
    });
});

describe("kpiProblem: the first problem, for validate_content", () => {
    it("is null for a usable spec", () => {
        expect(kpiProblem(good)).toBeNull();
    });

    it("names the field that is wrong", () => {
        expect(kpiProblem({ items: [{ value: "1" }] })).toMatch(/^items\.0\.label: вкажіть назву$/);
        expect(kpiProblem({ items: [] })).toMatch(/^items: Додайте хоча б один показник$/);
        expect(kpiProblem({ items: [{ label: "x", value: "1", trend: "sideways" }] })).toMatch(/trend має бути up, down або flat/);
    });
});

describe("search text: a key indicator keeps its words, its keys are not indexed", () => {
    const md = kpiFence(kpiSpecSchema.parse(good));

    it("indexes the label, the figure, the change and the note", () => {
        const plain = markdownToPlain(`Звіт.\n\n${md}\n\nКінець.`);
        expect(plain).toContain("Нових клієнтів");
        expect(plain).toContain("128");
        expect(plain).toContain("+12 %");
        expect(plain).toContain("за місяць");
        expect(plain).not.toMatch(/items|trend|goodWhen/);
    });

    it("keeps chart and diagram bodies out, as before", () => {
        const plain = markdownToPlain('Текст.\n\n```chart\n{"type": "bar", "labels": ["Січ"]}\n```\n\nКінець.');
        expect(plain).not.toContain("labels");
        expect(plain).toContain("Текст.");
    });
});

// The editor reads "" and null as "not set" (web/src/editor/kpiSpec.ts). The agent's schema must read them the same way,
// or validate_content flags a block that the editor shows correctly, and insert_kpi refuses what the editor accepts.
describe("null and empty optional fields: not set, as in the editor", () => {
    const base = { label: "Клієнти", value: "128" };

    it.each([
        ["trend", ""],
        ["trend", null],
        ["goodWhen", ""],
        ["goodWhen", null],
        ["unit", null],
        ["delta", null],
        ["caption", null],
    ])("%s: %j is accepted", (key, value) => {
        expect(kpiSpecSchema.safeParse({ items: [{ ...base, [key]: value }] }).success).toBe(true);
        expect(kpiProblem({ items: [{ ...base, [key]: value }] })).toBeNull();
    });

    it("an unset field is left out of the parsed item and the fence", () => {
        const parsed = kpiSpecSchema.parse({ items: [{ ...base, trend: "", goodWhen: null, unit: null, delta: null }] });
        expect(parsed.items[0]).toEqual(base);
        expect(kpiFence(parsed)).not.toMatch(/trend|goodWhen|unit|delta/);
    });

    it.each([
        ["label", null],
        ["value", ""],
    ])("a required %s: %j is still refused", (key, value) => {
        expect(kpiSpecSchema.safeParse({ items: [{ ...base, [key]: value }] }).success).toBe(false);
    });

    it("a wrong trend word is still refused, and an empty one is not", () => {
        expect(kpiProblem({ items: [{ ...base, trend: "sideways" }] })).toMatch(/trend має бути up, down або flat/);
        expect(kpiProblem({ items: [{ ...base, trend: "" }] })).toBeNull();
    });
});

// Expected: a figure written as a JSON number ("value": 128) was not found by search. Actual: only text values were read.
describe("kpiSearchText: a figure written as a JSON number is searchable", () => {
    it("reads the number as the editor shows it", () => {
        expect(kpiSearchText('{"items":[{"label":"Дохід","value":128,"unit":"%"}]}')).toBe("Дохід 128 %");
        expect(kpiSearchText('{"items":[{"label":"Ставка","value":4.5}]}')).toBe("Ставка 4.5");
    });

    it("a boolean or a null in a value is not a word", () => {
        expect(kpiSearchText('{"items":[{"label":"Дохід","value":true,"caption":null}]}')).toBe("Дохід");
    });
});

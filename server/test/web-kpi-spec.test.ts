import { describe, expect, it } from "vitest";
import { kpiFence, kpiSpecSchema } from "../src/content/kpi.js";
import { kpiTone, parseKpiSpec, sampleKpiSpec, serializeKpiSpec, type KpiSpec } from "../../web/src/editor/kpiSpec.js";

const item = (overrides: Record<string, unknown> = {}) => ({ label: "Клієнти", value: "128", ...overrides });
const parse = (value: unknown) => parseKpiSpec(JSON.stringify(value));

describe("parseKpiSpec: a usable spec", () => {
    it("accepts one to four items and keeps the optional fields", () => {
        const result = parse({ items: [item({ unit: "%", delta: "+12 %", trend: "up", goodWhen: "down", caption: "за місяць" })] });
        expect(result).toEqual({
            ok: true,
            spec: { items: [{ label: "Клієнти", value: "128", unit: "%", delta: "+12 %", trend: "up", goodWhen: "down", caption: "за місяць" }] },
        });
        const four = parse({ items: [item(), item(), item(), item()] });
        expect(four.ok).toBe(true);
    });

    it("trims text, writes a number value as text and treats an empty optional field as absent", () => {
        const result = parse({ items: [{ label: "  Дохід  ", value: 42, unit: "  ", delta: "", caption: " " }] });
        expect(result).toEqual({ ok: true, spec: { items: [{ label: "Дохід", value: "42" }] } });
    });

    it("treats an empty trend or goodWhen as not set", () => {
        const result = parse({ items: [item({ trend: "", goodWhen: "" })] });
        expect(result).toEqual({ ok: true, spec: { items: [{ label: "Клієнти", value: "128" }] } });
    });
});

describe("parseKpiSpec: problems come back in Ukrainian, never thrown", () => {
    it.each([
        ["not JSON", "{ items: ", /^Некоректний JSON:/],
        ["not an object", "[]", /^Блок пошкоджено: очікується об'єкт зі списком показників$/],
        ["items missing", "{}", /^Блок пошкоджено: поле «показники» має бути списком$/],
        ["no items", '{"items": []}', /^Додайте хоча б один показник$/],
        ["five items", JSON.stringify({ items: [item(), item(), item(), item(), item()] }), /^Не більше 4 показників$/],
        ["item not an object", '{"items": ["x"]}', /^Показник 1 має бути об'єктом$/],
        ["label missing", '{"items": [{"value": "1"}]}', /^Показник 1: вкажіть назву$/],
        ["value blank", '{"items": [{"label": "A", "value": "  "}]}', /^Показник 1: вкажіть значення$/],
        ["label too long", JSON.stringify({ items: [item({ label: "я".repeat(61) })] }), /^Показник 1: назва — не більше 60 символів$/],
        ["unit too long", JSON.stringify({ items: [item({ unit: "x".repeat(13) })] }), /^Показник 1: одиниця — не більше 12 символів$/],
        ["caption not text", JSON.stringify({ items: [item({ caption: true })] }), /^Показник 1: примітка має бути текстом$/],
        ["unknown trend", JSON.stringify({ items: [item({ trend: "sideways" })] }), /^Показник 1: тренд має бути «зростання», «спадання» або «без змін»$/],
        ["unknown goodWhen", JSON.stringify({ items: [item({ goodWhen: "left" })] }), /^Показник 1: добре, коли має бути «зростання» або «спадання»$/],
    ])("%s", (_name, source, message) => {
        const result = parseKpiSpec(source);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toMatch(message);
    });
});

describe("serializeKpiSpec", () => {
    it("writes keys in the editor's order and leaves unset optional keys out", () => {
        const spec: KpiSpec = { items: [{ label: "A", value: "1", caption: "c", goodWhen: "down", trend: "up", delta: "+1", unit: "%" }] };
        expect(serializeKpiSpec(spec)).toBe(
            ['{', '  "items": [', '    {', '      "label": "A",', '      "value": "1",', '      "unit": "%",', '      "delta": "+1",', '      "trend": "up",', '      "goodWhen": "down",', '      "caption": "c"', '    }', '  ]', '}'].join("\n"),
        );
        expect(serializeKpiSpec({ items: [{ label: "B", value: "2" }] })).toBe('{\n  "items": [\n    {\n      "label": "B",\n      "value": "2"\n    }\n  ]\n}');
    });

    it("round-trips through parseKpiSpec without change", () => {
        const sample = sampleKpiSpec();
        const text = serializeKpiSpec(sample);
        expect(parseKpiSpec(text)).toEqual({ ok: true, spec: sample });
        expect(serializeKpiSpec(sample)).toBe(text);
    });

    it("sample figures are a valid spec of three items", () => {
        expect(sampleKpiSpec().items).toHaveLength(3);
        expect(parseKpiSpec(serializeKpiSpec(sampleKpiSpec())).ok).toBe(true);
    });
});

describe("kpiTone: green when the trend runs the way the metric should", () => {
    it.each([
        [{ trend: "up", goodWhen: "up" }, "good"],
        [{ trend: "down", goodWhen: "down" }, "good"],
        [{ trend: "down", goodWhen: "up" }, "bad"],
        [{ trend: "up", goodWhen: "down" }, "bad"],
        [{ trend: "up" }, "good"],
        [{ trend: "down" }, "bad"],
        [{ trend: "flat", goodWhen: "up" }, "neutral"],
        [{ goodWhen: "down" }, "neutral"],
        [{}, "neutral"],
    ] as const)("%j", (input, tone) => {
        expect(kpiTone(input)).toBe(tone);
    });
});

describe("the server writes fences the editor reads", () => {
    it("a fence built by the server parses in the editor, with the same values", () => {
        const spec = kpiSpecSchema.parse({
            items: [
                { label: "Нових клієнтів", value: "128", delta: "+12 %", trend: "up", goodWhen: "up", caption: "за місяць" },
                { label: "Час відповіді", value: "4,2", unit: "год", delta: "−0,8 год", trend: "down", goodWhen: "down" },
            ],
        });
        const body = /```kpi\n([\s\S]*?)\n```/.exec(kpiFence(spec))![1];
        const parsed = parseKpiSpec(body);
        expect(parsed).toEqual({
            ok: true,
            spec: {
                items: [
                    { label: "Нових клієнтів", value: "128", delta: "+12 %", trend: "up", goodWhen: "up", caption: "за місяць" },
                    { label: "Час відповіді", value: "4,2", unit: "год", delta: "−0,8 год", trend: "down", goodWhen: "down" },
                ],
            },
        });
    });
});

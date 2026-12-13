import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KpiView } from "../../web/src/editor/KpiView.js";
import type { KpiItem } from "../../web/src/editor/kpiSpec.js";

const render = (item: KpiItem) => renderToStaticMarkup(createElement(KpiView, { spec: { items: [item] } }));

// The colour of a change is not the only sign of its tone: a reader without the colour (and a printed page) reads the word.
describe("KpiView: the tone of a change is also written out", () => {
    it("a good change carries «краще», visually hidden", () => {
        const html = render({ label: "Клієнти", value: "128", delta: "+12 %", trend: "up", goodWhen: "up" });
        expect(html).toContain('data-tone="good"');
        expect(html).toContain('<span class="sr-only kpi-tone-word">краще</span>');
    });

    it("a bad change carries «гірше», against a trend that the metric does not want", () => {
        const html = render({ label: "Витрати", value: "1,24", delta: "+3 %", trend: "up", goodWhen: "down" });
        expect(html).toContain('data-tone="bad"');
        expect(html).toContain('<span class="sr-only kpi-tone-word">гірше</span>');
    });

    it("a change with no direction has no tone word", () => {
        const html = render({ label: "Час", value: "4", delta: "0 %", trend: "flat" });
        expect(html).toContain('data-tone="neutral"');
        expect(html).not.toContain("kpi-tone-word");
    });
});

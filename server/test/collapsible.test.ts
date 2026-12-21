/**
 * Collapsible blocks (<details>) outside the editor: the builder agents and the import use, section edits, content
 * validation and search text. The editor's round trip is in editor-markdown.test.ts.
 */
import { describe, expect, it } from "vitest";
import { collapsibleBlock, detailsDepthChange } from "../src/content/collapsible.js";
import { scanDocument } from "../src/content/markdown-scan.js";
import { appendToPage, findReplace, insertSection, replaceSectionBody } from "../src/content/sections.js";
import { validateContent } from "../src/content/validate.js";
import { markdownToPlain } from "../src/search/text.js";
import { normalizeMarkdown } from "../src/markdown.js";

const PAGE = [
    "## Доступ",
    "",
    "Вступ.",
    "",
    "<details>",
    "<summary>Покроково</summary>",
    "",
    "### Крок 1",
    "",
    "Текст кроку.",
    "",
    "</details>",
    "",
    "## Кінець",
    "",
    "Все.",
].join("\n");

const noLinks = async (): Promise<ReadonlySet<string>> => new Set();

describe("collapsibleBlock", () => {
    it("writes the canonical form, the title on one line with markup escaped, and survives normalization", async () => {
        const block = collapsibleBlock("  A & B <b>\nдалі ", "Рядок\r\n\r\n- пункт\n");

        expect(block).toBe("<details>\n<summary>A & B &lt;b> далі</summary>\n\nРядок\n\n- пункт\n\n</details>");
        expect(await normalizeMarkdown(block)).toBe(block.replace("- пункт", "* пункт"));
    });

    it("escapes an ampersand only where it would start a character reference", () => {
        expect(collapsibleBlock("&amp; і &#38; і & так", "x")).toContain("<summary>&amp;amp; і &amp;#38; і & так</summary>");
    });

    it("counts opening and closing tags of a line", () => {
        expect(detailsDepthChange("<details>")).toBe(1);
        expect(detailsDepthChange("<details open><summary>x</summary>")).toBe(1);
        expect(detailsDepthChange("</details>")).toBe(-1);
        expect(detailsDepthChange("<details><summary>x</summary>текст</details>")).toBe(0);
        expect(detailsDepthChange("<detailsx> та <details-card>")).toBe(0);
        expect(detailsDepthChange("про details без тегів")).toBe(0);
    });
});

describe("sections and collapsible blocks", () => {
    it("leaves headings inside a body out of the outline, so a section holds the block whole", () => {
        const scan = scanDocument(PAGE);

        expect(scan.headings.map((h) => h.text)).toEqual(["Доступ", "Кінець"]);
        expect(scan.lines.slice(scan.headings[0].bodyStart, scan.headings[0].bodyEnd).join("\n")).toContain("</details>");
    });

    it("counts tags inside fenced code as text", () => {
        expect(scanDocument("```\n<details>\n```\n\n## Видно").headings.map((h) => h.text)).toEqual(["Видно"]);
    });

    it("replaces a section body holding a collapsible block, and refuses a body that leaves one open or closes one too many", () => {
        expect(replaceSectionBody(PAGE, "доступ-0", collapsibleBlock("Нове", "текст"))).toContain("<summary>Нове</summary>");
        expect(() => replaceSectionBody(PAGE, "доступ-0", "<details>\n<summary>x</summary>\n\nтекст")).toThrow(/Згортку не закрито/);
        expect(() => replaceSectionBody(PAGE, "доступ-0", "текст\n\n</details>")).toThrow(/Згортку не закрито/);
        expect(() => insertSection(PAGE, { where: "after", heading: "Нове", body: "<details>" })).toThrow(/Згортку не закрито/);
    });

    it("refuses an end-of-page insert onto a page that ends inside a collapsible block", () => {
        expect(() => appendToPage("<details>\n<summary>x</summary>\n\nтекст", "ще")).toThrow(/незакритою згорткою/);
        expect(appendToPage(PAGE, "ще")).toMatch(/Все\.\n\nще$/);
    });

    it("refuses a replacement that breaks a collapsible block, but not one on a page that was already broken", () => {
        expect(() => findReplace(PAGE, "</details>", "")).toThrow(/розбиває згортку/);
        expect(findReplace("<details>\nтекст", "текст", "інше").content).toBe("<details>\nінше");
    });
});

describe("validate_content and collapsible blocks", () => {
    it("accepts the canonical form and the one-line opening", async () => {
        expect(await validateContent(PAGE, noLinks)).toEqual([]);
        expect(await validateContent("<details><summary>x</summary>\nтекст\n</details>", noLinks)).toEqual([]);
    });

    it("reports a block left open, a stray closing tag and a missing title, with their lines", async () => {
        const warnings = await validateContent("<details>\n\nтекст\n\n</details>\n</details>\n\n<details>\n<summary>x</summary>", noLinks);

        expect(warnings.map((w) => [w.code, w.severity, w.line])).toEqual([
            ["bad_collapsible", "warning", 1],
            ["bad_collapsible", "error", 6],
            ["bad_collapsible", "error", 8],
        ]);
    });

    it("ignores tags inside fenced code", async () => {
        expect(await validateContent("```html\n<details>\n```", noLinks)).toEqual([]);
    });
});

describe("search text of a collapsible block", () => {
    it("keeps the title and the body and drops the tags", () => {
        expect(markdownToPlain(PAGE)).toBe("Доступ Вступ. Покроково Крок 1 Текст кроку. Кінець Все.");
    });
});

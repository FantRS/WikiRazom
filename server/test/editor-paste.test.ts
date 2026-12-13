/**
 * Paste normalizers of the page editor: Google Docs, Google Sheets, Word, Excel and plain-text tables.
 *
 * The normalizers live in web/src/editor/paste and run here unchanged. They use a DOM parser: jsdom, which is installed
 * for @blocknote/server-util, is loaded below and provides DOMParser for the module-level calls. Every fixture is a small
 * copy of what the browser puts on the clipboard, so the expected markup is what the editor receives after BlockNote's
 * own parsing. Pictures are classified here; their upload and re-hosting need the page and the browser, and are covered
 * by the handler in the web client.
 */
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import { serializeNodes } from "../../web/src/editor/paste/dom.js";
import { classifyImageSource, parseDataImage } from "../../web/src/editor/paste/images.js";
import { normalizeClipboardHtml, safeHref, unwrapGoogleRedirect } from "../../web/src/editor/paste/html.js";
import { matrixToChartSpec, parseDisplayedNumber, tableMatrix } from "../../web/src/editor/paste/tables.js";
import { parseTsv, tsvPasteHtml } from "../../web/src/editor/paste/tsv.js";
import { parseChartSpec, stringifyChartSpec } from "../../web/src/editor/chartSpec.js";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { prepareForMarkdown, tidyCalloutMarkdown, type CoreBlock } from "../../web/src/editor/markdown-core.js";
import { applyPastePlan, planPaste, type PlanBlock } from "../../web/src/editor/paste/insertion.js";
import { blocksInBand, overlaps, placePrompt, type Box } from "../../web/src/editor/paste/placement.js";

// jsdom comes with @blocknote/server-util (hoisted into the root node_modules). It is not a direct dependency of the
// server, so it is loaded through require, which has no typings to check against.
const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as { JSDOM: new () => { window: { DOMParser: typeof DOMParser } } };
Object.assign(globalThis, { DOMParser: new JSDOM().window.DOMParser });
afterAll(() => {
    Reflect.deleteProperty(globalThis, "DOMParser");
});

/** Markup of a clipboard HTML after normalization, and the normalized result. */
function paste(html: string) {
    const result = normalizeClipboardHtml(html);
    return { result, markup: serializeNodes(result.body) };
}

// Google Docs: the docs-internal-guid wrapper, a heading, bold and italic spans, a link behind a google.com redirect, a
// nested list (aria-level and margin-left), and a plain paragraph.
const GOOGLE_DOCS = [
    '<meta charset="utf-8">',
    '<b style="font-weight:normal;" id="docs-internal-guid-3a6f0c1e-7fff-5d2a-9b8c-0a1b2c3d4e5f">',
    '<h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;">',
    '<span style="font-size:20pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:700;font-style:normal;text-decoration:none;vertical-align:baseline;white-space:pre-wrap;">Квартальний звіт</span></h1>',
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">',
    '<span style="font-size:11pt;font-family:Arial,sans-serif;background-color:transparent;font-weight:700;font-style:normal;text-decoration:none;vertical-align:baseline;white-space:pre-wrap;">Жирний</span>',
    '<span style="font-size:11pt;font-family:Arial,sans-serif;background-color:transparent;font-weight:400;font-style:italic;text-decoration:underline;vertical-align:baseline;white-space:pre-wrap;"> курсив і підкреслений</span>',
    '<span style="font-size:11pt;font-family:Arial,sans-serif;font-weight:400;font-style:normal;text-decoration:none;white-space:pre-wrap;"> </span>',
    '<a href="https://www.google.com/url?q=https://example.com/report&amp;sa=D&amp;source=editors&amp;ust=1700000000&amp;usg=AOvVaw0xyz" style="text-decoration:none;">',
    '<span style="font-size:11pt;color:#1155cc;font-weight:400;font-style:normal;text-decoration:underline;white-space:pre-wrap;">посилання</span></a></p>',
    '<ul style="margin-top:0pt;margin-bottom:0pt;">',
    '<li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;" aria-level="1"><p dir="ltr" role="presentation"><span style="font-size:11pt;">Перший пункт</span></p></li>',
    '<li dir="ltr" style="list-style-type:circle;font-size:11pt;margin-left:36pt;" aria-level="2"><p dir="ltr" role="presentation"><span>Вкладений пункт</span></p></li>',
    '<li dir="ltr" style="list-style-type:disc;" aria-level="1"><p dir="ltr" role="presentation"><span>Другий пункт</span></p></li>',
    "</ul>",
    '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;">Звичайний абзац</span></p>',
    "</b>",
].join("");

// Google Sheets: the google-sheets-html-origin wrapper with its own style block, colspan in the header, rowspan in the
// first column, and displayed numbers with a space and a decimal comma.
const GOOGLE_SHEETS = [
    "<meta charset='utf-8'>",
    '<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;} br {mso-data-placement:same-cell;} --></style>',
    '<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;border-collapse:collapse;">',
    '<colgroup><col width="120" /><col width="90" /><col width="90" /><col width="90" /></colgroup>',
    "<tbody>",
    '<tr style="height:21px;">',
    '<td colspan="2" rowspan="1" data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;Регіон&quot;}" style="overflow:hidden;padding:2px 3px;vertical-align:bottom;border:1px solid #cccccc;">Регіон</td>',
    '<td data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;Q1&quot;}" style="overflow:hidden;">Q1</td>',
    '<td data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;Q2&quot;}" style="overflow:hidden;">Q2</td>',
    "</tr>",
    '<tr style="height:21px;"><td rowspan="2" style="vertical-align:middle;">Захід</td><td>Львів</td>',
    '<td data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:1200.5}" style="text-align:right;">1 200,5</td>',
    '<td data-sheets-value="{&quot;1&quot;:3,&quot;3&quot;:1300}" style="text-align:right;">1 300</td></tr>',
    '<tr style="height:21px;"><td>Ужгород</td><td style="text-align:right;">900</td><td style="text-align:right;">–</td></tr>',
    "</tbody></table></google-sheets-html-origin>",
].join("");

// Word: MsoHeading1 with outline level, a bold run with mso styles, a two-level list built from mso-list markers, Office
// conditional comments in the head and the body, and o:p paragraph marks.
const WORD = [
    '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head>',
    '<meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=Generator content="Microsoft Word 15">',
    '<style><!-- /* Font Definitions */ @font-face {font-family:"Cambria Math"; panose-1:2 4 5 3 5 4 6 3 2 4;} p.MsoNormal {mso-style-name:Обычный; margin:0cm;} --></style>',
    "<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->",
    "</head><body lang=UK style='tab-interval:35.4pt'><!--StartFragment-->",
    "<p class=MsoHeading1 style='margin-top:12.0pt;mso-outline-level:1'><span lang=UK style='font-size:16.0pt;mso-bidi-font-size:12.0pt;font-family:\"Calibri\",sans-serif;mso-bidi-font-weight:bold'>Звіт про роботу</span><o:p></o:p></p>",
    "<p class=MsoNormal><b><span lang=UK style='mso-bidi-font-weight:normal'>Жирний</span></b><span lang=UK> звичайний текст</span><o:p></o:p></p>",
    "<p class=MsoListParagraphCxSpFirst style='margin-left:36.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span lang=UK style='mso-list:Ignore'>1.<span style='font:7.0pt \"Times New Roman\"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span><![endif]><span lang=UK>Перший пункт</span><o:p></o:p></p>",
    "<p class=MsoListParagraphCxSpLast style='margin-left:72.0pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span lang=UK style='mso-list:Ignore'>а)<span style='font:7.0pt \"Times New Roman\"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span><![endif]><span lang=UK>Вкладений пункт</span><o:p></o:p></p>",
    "<!--EndFragment--></body></html>",
].join("");

// Excel: a table without thead, with x:num attributes and a decimal comma.
const EXCEL = [
    '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body>',
    "<table border=0 cellpadding=0 cellspacing=0 width=300 style='border-collapse:collapse'>",
    "<tr height=20 style='height:15.0pt'><td height=20 width=100 style='height:15.0pt;width:75pt'>Товар</td><td width=100 style='width:75pt'>Ціна</td></tr>",
    "<tr height=20><td height=20>Хліб</td><td align=right x:num>25,50</td></tr>",
    "</table></body></html>",
].join("");

describe("Google Docs clipboard", () => {
    const { result, markup } = paste(GOOGLE_DOCS);

    it("drops the docs-internal-guid wrapper and every inline style", () => {
        expect(markup).not.toMatch(/docs-internal-guid|style=|class=|id=|<span|<b>|<meta/);
    });

    it("turns the heading and the bold, italic, underlined spans into semantic tags", () => {
        expect(markup.startsWith("<h1>Квартальний звіт</h1><p><strong>Жирний</strong><em><u> курсив і підкреслений</u></em> ")).toBe(true);
    });

    it("unwraps the google.com redirect and keeps the target link", () => {
        expect(markup).toContain('<a href="https://example.com/report">посилання</a></p>');
    });

    it("nests list items by aria-level", () => {
        expect(markup).toContain("<ul><li>Перший пункт<ul><li>Вкладений пункт</li></ul></li><li>Другий пункт</li></ul>");
    });

    it("keeps the full text in order", () => {
        expect(result.body.textContent).toBe("Квартальний звіт" + "Жирний курсив і підкреслений посилання" + "Перший пункт" + "Вкладений пункт" + "Другий пункт" + "Звичайний абзац");
    });

    it("produces the whole markup", () => {
        expect(markup).toBe(
            '<h1>Квартальний звіт</h1><p><strong>Жирний</strong><em><u> курсив і підкреслений</u></em> <a href="https://example.com/report">посилання</a></p>' +
                "<ul><li>Перший пункт<ul><li>Вкладений пункт</li></ul></li><li>Другий пункт</li></ul><p>Звичайний абзац</p>",
        );
    });
});

describe("Google Sheets clipboard", () => {
    const { result, markup } = paste(GOOGLE_SHEETS);

    it("removes the wrapper and its style block", () => {
        expect(markup).not.toMatch(/google-sheets|<style|data-sheets|<col|colgroup|style=/);
    });

    it("expands colspan and rowspan into a rectangular table with a header row", () => {
        expect(tableMatrix(result.tables[0])).toEqual([
            ["Регіон", "", "Q1", "Q2"],
            ["Захід", "Львів", "1 200,5", "1 300"],
            ["", "Ужгород", "900", "–"],
        ]);
        expect(markup).toBe(
            "<table><tbody>" +
                "<tr><th>Регіон</th><th></th><th>Q1</th><th>Q2</th></tr>" +
                "<tr><td>Захід</td><td>Львів</td><td>1 200,5</td><td>1 300</td></tr>" +
                "<tr><td></td><td>Ужгород</td><td>900</td><td>–</td></tr>" +
                "</tbody></table>",
        );
    });

    it("gives the table a chart with the numeric columns as series", () => {
        const spec = matrixToChartSpec(tableMatrix(result.tables[0]));
        expect(spec).not.toBeNull();
        expect(spec?.type).toBe("bar");
        expect(spec?.series.map((series) => series.name)).toEqual(["Q1", "Q2"]);
        expect(spec?.series.map((series) => series.values)).toEqual([
            [1200.5, 900],
            [1300, null],
        ]);
        // The merged first-column cell repeats its label, so both rows keep the region.
        expect(spec?.labels).toEqual(["Захід", "Захід"]);
    });
});

describe("Word clipboard", () => {
    const { result, markup } = paste(WORD);

    it("removes the Office head, conditional comments, mso markup and o:p marks", () => {
        expect(markup).not.toMatch(/mso|<!--|<o:|<style|<xml|lang=|class=|<span|<p class/);
        expect(result.body.textContent).not.toMatch(/Font Definitions|WordDocument/);
    });

    it("maps the Word heading and the list markers to a heading and an ordered list", () => {
        expect(markup).toBe(
            "<h1>Звіт про роботу</h1><p><strong>Жирний</strong> звичайний текст</p>" +
                "<ol><li>Перший пункт<ol><li>Вкладений пункт</li></ol></li></ol>",
        );
    });
});

describe("Excel and LibreOffice tables", () => {
    it("makes a clean table with a header row and a decimal comma kept as displayed", () => {
        const { result, markup } = paste(EXCEL);
        expect(markup).toBe("<table><tbody><tr><th>Товар</th><th>Ціна</th></tr><tr><td>Хліб</td><td>25,50</td></tr></tbody></table>");
        const spec = matrixToChartSpec(tableMatrix(result.tables[0]));
        expect(spec?.series).toEqual([{ name: "Ціна", values: [25.5] }]);
    });
});

describe("clipboard markup rules", () => {
    it("removes scripts, event handlers, iframes and comments", () => {
        const { markup } = paste('<!-- secret --><script>alert(1)</script><p onclick="steal()">Текст<iframe src="https://x.example"></iframe></p>');
        expect(markup).toBe("<p>Текст</p>");
    });

    it("keeps only http, https and mailto links, unwrapping the others", () => {
        const { markup } = paste('<p><a href="javascript:alert(1)">клік</a> і <a href="#heading-1">назад</a> та <a href="https://example.com/a">сайт</a></p>');
        expect(markup).toBe('<p>клік і назад та <a href="https://example.com/a">сайт</a></p>');
    });

    it("classifies pictures and drops the ones with no usable address", () => {
        const { result, markup } = paste(
            '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="схема"><img src="https://lh7-rt.googleusercontent.com/docsz/AD_4nXfQ"><img src="https://cdn.example.org/a.png"><img src="file:///C:/Users/image001.png"></p>',
        );
        expect(result.images.map((image) => image.kind)).toEqual(["data", "googleusercontent", "remote"]);
        expect(markup).toBe(
            '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="схема"><img src="https://lh7-rt.googleusercontent.com/docsz/AD_4nXfQ"><img src="https://cdn.example.org/a.png"></p>',
        );
    });

    it("turns layout boxes into paragraphs and keeps the text between them", () => {
        const { markup } = paste('<div>Один</div><div>Два <span style="font-weight:700">жирно</span></div>');
        expect(markup).toBe("<p>Один</p><p>Два <strong>жирно</strong></p>");
    });

    it("keeps the spacing of the text and changes only line feeds", () => {
        const { markup } = paste("<p>Дві   пробіли\nта перенос</p>");
        expect(markup).toBe("<p>Дві   пробіли та перенос</p>");
    });

    it("removes empty spans and blank paragraphs at the edges", () => {
        const { markup } = paste('<p><br></p><p><span style="font-weight:700"></span>Текст</p><p><br></p>');
        expect(markup).toBe("<p>Текст</p>");
    });

    it("reports a paste with nothing to show as empty", () => {
        expect(paste('<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-1"></b>').result.empty).toBe(true);
    });

    it("builds nested lists from margin-left when there is no aria-level", () => {
        const { markup } = paste('<ul><li style="margin-left:36pt">A</li><li style="margin-left:72pt">B</li><li style="margin-left:36pt">C</li></ul>');
        expect(markup).toBe("<ul><li>A<ul><li>B</li></ul></li><li>C</li></ul>");
    });

    it("starts a new list where the list type changes", () => {
        const { markup } = paste("<ol><li>Раз</li></ol><ul><li>Два</li></ul>");
        expect(markup).toBe("<ol><li>Раз</li></ol><ul><li>Два</li></ul>");
    });

    it("pads short rows of a table and keeps the text of every cell", () => {
        const { result, markup } = paste("<table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>");
        expect(tableMatrix(result.tables[0])).toEqual([
            ["A", "B"],
            ["C", ""],
        ]);
        expect(markup).toBe("<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>C</td><td></td></tr></tbody></table>");
    });
});

describe("Google links and image sources", () => {
    it("unwraps the redirect of google.com/url", () => {
        expect(unwrapGoogleRedirect("https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fa&sa=D")).toBe("https://example.com/a");
        expect(unwrapGoogleRedirect("https://example.com/x")).toBe("https://example.com/x");
    });

    it("accepts only http, https and mailto", () => {
        expect(safeHref("  https://example.com ")).toBe("https://example.com");
        expect(safeHref("mailto:ops@example.com")).toBe("mailto:ops@example.com");
        expect(safeHref("javascript:alert(1)")).toBeNull();
        expect(safeHref("#top")).toBeNull();
    });

    it("classifies image sources", () => {
        expect(classifyImageSource("data:image/jpeg;base64,/9j/4AAQ")).toBe("data");
        expect(classifyImageSource("data:image/svg+xml;base64,PHN2Zy8+")).toBeNull();
        expect(classifyImageSource("https://googleusercontent.com/a")).toBe("googleusercontent");
        expect(classifyImageSource("https://docs.googleusercontent.com/x")).toBe("googleusercontent");
        expect(classifyImageSource("https://evil.example.com/googleusercontent.com.png")).toBe("remote");
        expect(classifyImageSource("cid:image001.png@01DA")).toBeNull();
    });

    it("decodes a data image to its bytes", () => {
        const image = parseDataImage("data:image/png;base64,iVBORw0KGgo=");
        expect(image?.mime).toBe("image/png");
        expect(Array.from(image?.bytes ?? []).slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
        expect(parseDataImage("data:image/png;base64,%%%")).toBeNull();
    });
});

describe("numbers as displayed", () => {
    it("reads the numbers that spreadsheets display", () => {
        expect(parseDisplayedNumber("1 200,5")).toBe(1200.5);
        expect(parseDisplayedNumber("1\u00a0200,5")).toBe(1200.5);
        expect(parseDisplayedNumber("$1,200.50")).toBe(1200.5);
        expect(parseDisplayedNumber("1.234.567,89")).toBe(1234567.89);
        expect(parseDisplayedNumber("12%")).toBe(12);
        expect(parseDisplayedNumber("(150)")).toBe(-150);
        expect(parseDisplayedNumber("−5")).toBe(-5);
        expect(parseDisplayedNumber("-7,25")).toBe(-7.25);
        expect(parseDisplayedNumber("2024")).toBe(2024);
    });

    it("treats an empty cell or a dash as no value, and text as not a number", () => {
        expect(parseDisplayedNumber("")).toBeNull();
        expect(parseDisplayedNumber("–")).toBeNull();
        expect(parseDisplayedNumber("—")).toBeNull();
        expect(parseDisplayedNumber("n/a")).toBeUndefined();
        expect(parseDisplayedNumber("12.03.2024")).toBeUndefined();
    });
});

describe("tables that become charts", () => {
    it("makes a line chart for year labels", () => {
        const spec = matrixToChartSpec([
            ["Рік", "Виторг"],
            ["2024", "10"],
            ["2025", "12"],
        ]);
        expect(spec?.type).toBe("line");
        expect(spec?.labels).toEqual(["2024", "2025"]);
    });

    it("offers no chart for a table without numeric columns", () => {
        expect(
            matrixToChartSpec([
                ["A", "B"],
                ["x", "y"],
            ]),
        ).toBeNull();
    });

    it("produces a chart that the chart editor accepts", () => {
        const spec = matrixToChartSpec([
            ["Місяць", "Дохід", "Витрати"],
            ["Січень", "1 200", "900"],
            ["Лютий", "1 300,5", "–"],
        ]);
        expect(spec).not.toBeNull();
        const parsed = parseChartSpec(stringifyChartSpec(spec!));
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.spec.labels).toEqual(["Січень", "Лютий"]);
            expect(parsed.spec.series[1].values).toEqual([900, null]);
        }
    });
});

describe("plain-text tables", () => {
    it("reads tab-separated lines as rows, keeping quoted line breaks", () => {
        expect(parseTsv('Опис\tСума\n"рядок\nз переносом"\t10\n')).toEqual([
            ["Опис", "Сума"],
            ["рядок\nз переносом", "10"],
        ]);
    });

    it("leaves plain text alone", () => {
        expect(parseTsv("просто текст\nіще рядок")).toBeNull();
        expect(parseTsv("один\tрядок")).toBeNull();
    });

    it("does not take tab-indented code for a table", () => {
        expect(parseTsv("def f():\n\treturn 1\n\tpass")).toBeNull();
        expect(parseTsv("\tfoo\n\tbar")).toBeNull();
    });

    it("needs the same number of cells in every row", () => {
        expect(parseTsv("A\tB\tC\n1\t2")).toBeNull();
    });

    it("builds a table whose first row is the header", () => {
        expect(tsvPasteHtml([["Місяць", "Дохід"], ["Січень", "1 200"]])).toBe(
            "<table><tbody><tr><th>Місяць</th><th>Дохід</th></tr><tr><td>Січень</td><td>1 200</td></tr></tbody></table>",
        );
    });
});

// The editor's own parser and Markdown serializer (server side of BlockNote, the same versions the browser runs).
const blockEditor = ServerBlockNoteEditor.create();
type Serialize = Parameters<typeof blockEditor.blocksToMarkdownLossy>[0];

/** Google Docs fragment of the design QA: a heading, a paragraph with bold, italic and a redirect link, and a nested list. */
const DOCS_FRAGMENT = [
    '<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-7e21">',
    '<h2 dir="ltr"><span style="font-size:16pt;font-weight:700;">Звіт за квартал</span></h2>',
    '<p dir="ltr"><span style="font-weight:700;">Важливо:</span><span style="font-weight:400;"> дані зведено в </span>',
    '<a href="https://www.google.com/url?q=https://example.com/report&amp;sa=D&amp;usg=AOvVaw0x"><span style="font-weight:400;text-decoration:underline;">посиланням</span></a><span>.</span></p>',
    '<ul><li aria-level="1"><p><span>Доходи</span></p></li><li aria-level="2"><p><span>Продаж</span></p></li></ul>',
    "</b>",
].join("");

/** The save path of the editor (web/src/editor/markdown.ts toMarkdown): prepared blocks -> Markdown -> callout tidy. */
async function saveMarkdown(blocks: readonly PlanBlock[]): Promise<string> {
    const markdown = await blockEditor.blocksToMarkdownLossy(prepareForMarkdown(blocks as unknown as CoreBlock[]) as unknown as Serialize);
    return tidyCalloutMarkdown(markdown);
}

/** A paste as the editor performs it: normalized HTML -> the editor's blocks -> the plan -> the document. */
async function pasteInto(doc: readonly PlanBlock[], cursorId: string | undefined, html: string): Promise<PlanBlock[]> {
    const pasted = (await blockEditor.tryParseHTMLToBlocks(serializeNodes(normalizeClipboardHtml(html).body))) as unknown as PlanBlock[];
    return applyPastePlan(doc, planPaste(doc, cursorId, pasted));
}

async function documentFrom(markdown: string): Promise<PlanBlock[]> {
    return (await blockEditor.tryParseMarkdownToBlocks(markdown)) as unknown as PlanBlock[];
}

function textOf(block: PlanBlock): string {
    return (Array.isArray(block.content) ? block.content : []).map((item) => (item as { text?: string }).text ?? "").join("");
}

/** Id of the first block (nested ones included) whose text is the given one. */
function idOf(blocks: readonly PlanBlock[], text: string): string {
    const found = findIdOf(blocks, text);
    if (found === undefined) throw new Error(`no block with text ${text}`);
    return found;
}

function findIdOf(blocks: readonly PlanBlock[], text: string): string | undefined {
    for (const block of blocks) {
        if (textOf(block) === text) return block.id;
        const inner = block.children ? findIdOf(block.children, text) : undefined;
        if (inner !== undefined) return inner;
    }
    return undefined;
}

describe("paste placement", () => {
    it("starts a heading after a filled paragraph instead of joining the text", async () => {
        const doc = await documentFrom("Початок.");
        const after = await pasteInto(doc, doc[0].id, DOCS_FRAGMENT);
        expect(after.map((block) => block.type)).toEqual(["paragraph", "heading", "paragraph", "bulletListItem"]);
        expect(textOf(after[0])).toBe("Початок.");
    });

    it("replaces an empty paragraph with the pasted blocks", async () => {
        const doc: PlanBlock[] = [{ id: "empty", type: "paragraph", content: [], children: [] }];
        const after = await pasteInto(doc, "empty", DOCS_FRAGMENT);
        expect(after.some((block) => block.id === "empty")).toBe(false);
        expect(after[0].type).toBe("heading");
    });

    it("joins a pasted paragraph to the text at the cursor", async () => {
        const doc = await documentFrom("Початок.");
        const after = await pasteInto(doc, doc[0].id, "<p>Продовження</p>");
        expect(after).toHaveLength(1);
        expect(textOf(after[0])).toBe("Початок.Продовження");
    });

    it("puts a table after the list the cursor is in, not inside the item", async () => {
        const doc = await documentFrom("- Перший\n    - Другий");
        const after = await pasteInto(doc, idOf(doc, "Другий"), GOOGLE_SHEETS);
        expect(after.map((block) => block.type)).toEqual(["bulletListItem", "table"]);
        expect(after[0].children?.map((block) => textOf(block))).toEqual(["Другий"]);
    });

    it("keeps pasted list items at the level of the cursor", async () => {
        const doc = await documentFrom("- Перший\n    - Другий");
        const after = await pasteInto(doc, idOf(doc, "Другий"), "<ul><li>Третій</li></ul>");
        expect(after[0].children?.map((block) => textOf(block))).toEqual(["Другий", "Третій"]);
    });

    it("saves the Google Docs paste and the Sheets table as Markdown with the expected structure", async () => {
        const doc = await documentFrom("Початок.");
        const withDocs = await pasteInto(doc, doc[0].id, DOCS_FRAGMENT);
        const withSheets = await pasteInto(withDocs, idOf(withDocs, "Продаж"), GOOGLE_SHEETS);
        const markdown = await saveMarkdown(withSheets);
        expect(markdown).toContain("## Звіт за квартал");
        expect(markdown).toContain("**Важливо:**");
        expect(markdown).toContain("[посиланням](https://example.com/report)");
        expect(markdown).toMatch(/^[*-] Доходи\n {2,}[*-] Продаж$/m);
        expect(markdown).not.toContain("Початок.## ");
        // The table starts at the left margin, after the list, with its header row.
        expect(markdown).toMatch(/\n\n\| Регіон +\| +\| Q1 +\| Q2 +\|\n/);
        expect(markdown).toMatch(/^\| -+ \| -+ \| -+ \| -+ \|$/m);
    });
});

describe("table prompt placement", () => {
    const viewport = { width: 1000, height: 800 };
    const size = { width: 300, height: 36 };
    const table: Box = { top: 200, bottom: 400, left: 100, right: 700 };

    it("sits above the table's top-right corner with an 8px gap", () => {
        expect(placePrompt(table, size, [], viewport)).toEqual({ top: 156, left: 400 });
    });

    it("goes below the table when there is no room above", () => {
        expect(placePrompt({ top: 20, bottom: 300, left: 100, right: 700 }, size, [], viewport)).toEqual({ top: 308, left: 400 });
    });

    it("does not cover a line of text: it moves below, or is not shown when neither place is clear", () => {
        const lineAbove: Box = { top: 150, bottom: 170, left: 380, right: 720 };
        const lineBelow: Box = { top: 410, bottom: 430, left: 380, right: 720 };
        expect(placePrompt(table, size, [lineAbove], viewport)).toEqual({ top: 408, left: 400 });
        expect(placePrompt(table, size, [lineAbove, lineBelow], viewport)).toBeNull();
    });

    it("keeps the prompt inside a narrow viewport", () => {
        expect(placePrompt({ top: 200, bottom: 400, left: 0, right: 200 }, size, [], { width: 320, height: 800 })?.left).toBe(8);
    });

    it("counts touching boxes as clear", () => {
        expect(overlaps({ top: 0, bottom: 10, left: 0, right: 10 }, { top: 10, bottom: 20, left: 0, right: 10 })).toBe(false);
    });
});

describe("table prompt scan", () => {
    /** Text blocks 20px tall, one under another: block i covers the rows from 20i to 20i + 20. */
    const stacked = (count: number): Box[] => Array.from({ length: count }, (_, i) => ({ top: i * 20, bottom: i * 20 + 20, left: 0, right: 500 }));
    const band = (top: number, bottom: number): Box => ({ top, bottom, left: 0, right: 1000 });

    it("finds the blocks that reach the band on both sides of the table", () => {
        const boxes = stacked(1000);
        // The table comes after block 14; the band 300..500 reaches blocks 14 to 25.
        expect(blocksInBand(boxes.length, 15, (i) => boxes[i], band(300, 500))).toEqual(Array.from({ length: 12 }, (_, k) => 14 + k));
    });

    it("reads only the blocks near the band, not the whole page", () => {
        const boxes = stacked(1000);
        const read = new Set<number>();
        blocksInBand(
            boxes.length,
            15,
            (i) => {
                read.add(i);
                return boxes[i];
            },
            band(300, 500),
        );
        expect(read.size).toBeLessThan(20);
        expect(read.has(999)).toBe(false);
    });

    it("finds the blocks at the start and at the end of the page", () => {
        const boxes = stacked(10);
        // Table first: the band from above the page to row 50 reaches blocks 0 to 2.
        expect(blocksInBand(10, 0, (i) => boxes[i], band(-80, 50))).toEqual([0, 1, 2]);
        // Table last: the band from row 120 reaches blocks 5 to 9.
        expect(blocksInBand(10, 10, (i) => boxes[i], band(120, 320))).toEqual([5, 6, 7, 8, 9]);
    });

    it("passes over a block with no area without ending the scan", () => {
        // Block 1 is not drawn (an empty box) between two blocks in the band: the scan still reaches block 0.
        const boxes: Box[] = [
            { top: 100, bottom: 120, left: 0, right: 500 },
            { top: 0, bottom: 0, left: 0, right: 0 },
            { top: 130, bottom: 150, left: 0, right: 500 },
        ];
        expect(blocksInBand(3, 3, (i) => boxes[i], band(90, 200))).toEqual([0, 2]);
    });

    it("returns nothing when no block reaches the band", () => {
        const boxes = stacked(10);
        expect(blocksInBand(10, 5, (i) => boxes[i], band(1000, 1100))).toEqual([]);
    });
});

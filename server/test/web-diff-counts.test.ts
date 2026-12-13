import { describe, expect, it } from "vitest";
import { buildMarkdownDiff } from "../../web/src/components/diff/diffModel.js";
import { countDiffLines as webCountDiffLines } from "../../web/src/components/diff/diffCounts.js";
import { countChangedLines, countDiffLines, proposalLines } from "../src/proposal-stats.js";

// One proposal shows its "+N −M" in three places: the proposal list (counts stored by the server), the proposal screen
// (the server line diff) and the toolbar of the "Зміни" tab (the diff engine of the browser). The three used to disagree:
// the screen counted blank lines, and a last line without a final break counted as removed and added again.

const CASES: { name: string; base: string; proposed: string; expected: { added: number; removed: number } }[] = [
    {
        name: "a paragraph appended after a last line without a final break",
        base: "Перший абзац.\nДругий рядок",
        proposed: "Перший абзац.\nДругий рядок\n\nНовий абзац",
        expected: { added: 1, removed: 0 },
    },
    {
        name: "a heading and a paragraph appended, blank lines between them",
        base: "# Заголовок\n\nТекст",
        proposed: "# Заголовок\n\nТекст\n\n## Наставники\n\nКожен новачок отримує наставника.",
        expected: { added: 2, removed: 0 },
    },
    {
        name: "one line replaced",
        base: "a\nb\nc",
        proposed: "a\nB\nc",
        expected: { added: 1, removed: 1 },
    },
    {
        name: "a line removed from the middle",
        base: "a\n\nb\n\nc\n",
        proposed: "a\n\nc\n",
        expected: { added: 0, removed: 1 },
    },
    {
        name: "only blank lines added",
        base: "a\nb",
        proposed: "a\n\n\nb",
        expected: { added: 0, removed: 0 },
    },
    {
        name: "a new page against an empty base",
        base: "",
        proposed: "Заголовок\n\nТекст сторінки",
        expected: { added: 2, removed: 0 },
    },
];

describe("proposal change size is one number everywhere", () => {
    for (const { name, base, proposed, expected } of CASES) {
        it(`list, screen and toolbar agree: ${name}`, async () => {
            const stored = await countChangedLines(base, proposed);
            const lines = await proposalLines(base, proposed);
            expect(lines).not.toBeNull();
            const screen = webCountDiffLines(lines ?? []);
            const toolbar = buildMarkdownDiff(base, proposed, "v1", "Пропозиція");

            expect(stored).toEqual(expected);
            expect(countDiffLines(lines ?? [])).toEqual(expected);
            expect(screen).toEqual(expected);
            expect({ added: toolbar.added, removed: toolbar.removed }).toEqual(expected);
        });
    }

    it("the screen diff has no trailing blank entry for the added final break", async () => {
        const lines = await proposalLines("a\nb", "a\nb\nc");
        expect(lines).toEqual([
            { op: "same", text: "a" },
            { op: "same", text: "b" },
            { op: "add", text: "c" },
        ]);
    });
});

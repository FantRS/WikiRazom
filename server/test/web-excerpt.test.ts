/**
 * Page excerpts without the title they start with (the feed and the palette), and the move of highlight ranges when that
 * leading part is cut. Pure functions.
 */
import { describe, expect, it } from "vitest";
import { cutTitlePrefix, shiftRanges, stripTitlePrefix } from "../../web/src/excerpt.js";

describe("stripTitlePrefix", () => {
    it("removes the title and the separator after it", () => {
        expect(stripTitlePrefix("Демо: можливості редактора Ця сторінка показує", "Демо: можливості редактора")).toBe("Ця сторінка показує");
        expect(stripTitlePrefix("Демо — текст сторінки", "Демо")).toBe("текст сторінки");
    });

    it("ignores case and extra whitespace", () => {
        expect(stripTitlePrefix("  демо   текст  ", "Демо")).toBe("текст");
    });

    it("needs a word boundary, so a longer word is kept", () => {
        expect(stripTitlePrefix("Демонстрація процесу", "Демо")).toBe("Демонстрація процесу");
    });

    it("leaves an excerpt that does not start with the title as it is", () => {
        expect(stripTitlePrefix("Ось текст про демо", "Демо")).toBe("Ось текст про демо");
    });

    it("escapes the title, so its punctuation is plain text", () => {
        expect(stripTitlePrefix("C++ (beta) нотатки", "C++ (beta)")).toBe("нотатки");
    });

    it("returns the trimmed excerpt when there is no title or no text", () => {
        expect(stripTitlePrefix("  текст  ", "")).toBe("текст");
        expect(stripTitlePrefix("", "Демо")).toBe("");
    });

    it("gives an empty text when only the title was there", () => {
        expect(stripTitlePrefix("Демо", "Демо")).toBe("");
    });
});

describe("cutTitlePrefix", () => {
    it("counts the cut from the start of the untrimmed excerpt", () => {
        const excerpt = "  Демо: Текст";
        const { text, cut } = cutTitlePrefix(excerpt, "Демо");
        expect(text).toBe("Текст");
        expect(excerpt.slice(cut)).toBe(text);
    });

    it("counts the cut when nothing is removed except leading whitespace", () => {
        const excerpt = "   Ось текст";
        const { text, cut } = cutTitlePrefix(excerpt, "Демо");
        expect(text).toBe("Ось текст");
        expect(excerpt.slice(cut)).toBe(text);
    });
});

describe("shiftRanges", () => {
    it("moves ranges left by the cut", () => {
        expect(shiftRanges([[10, 14]], 8, 20)).toEqual([[2, 6]]);
    });

    it("drops ranges that lie inside the cut and clips the ones that run past the end", () => {
        expect(
            shiftRanges(
                [
                    [2, 5],
                    [15, 30],
                ],
                8,
                10,
            ),
        ).toEqual([[7, 10]]);
    });

    it("keeps the order of the ranges", () => {
        expect(
            shiftRanges(
                [
                    [9, 11],
                    [13, 15],
                ],
                8,
                20,
            ),
        ).toEqual([
            [1, 3],
            [5, 7],
        ]);
    });
});

import { describe, expect, it } from "vitest";
import { getFreshness } from "../../web/src/freshness.js";

const DAY = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();

describe("getFreshness: overdue pages", () => {
    it.each([
        [1, "Прострочено 1 день"],
        [2, "Прострочено 2 дні"],
        [5, "Прострочено 5 днів"],
        [11, "Прострочено 11 днів"],
        [21, "Прострочено 21 день"],
        [22, "Прострочено 22 дні"],
        [111, "Прострочено 111 днів"],
    ])("%i days overdue reads %s", (days, label) => {
        const fresh = getFreshness({ stale: true, reviewIntervalDays: 30, reviewDueAt: ago(days * DAY + DAY / 2) });
        expect(fresh?.tone).toBe("red");
        expect(fresh?.label).toBe(label);
    });

    it("a page overdue by a few hours still reads as one day overdue (never zero)", () => {
        const fresh = getFreshness({ stale: true, reviewIntervalDays: 7, reviewDueAt: ago(3 * HOUR_MS) });
        expect(fresh?.label).toBe("Прострочено 1 день");
    });

    it("overdue without a due date uses the generic label", () => {
        expect(getFreshness({ stale: true, reviewIntervalDays: 7, reviewDueAt: null })?.label).toBe("Прострочено");
    });

    // Expected: an unparsable due date must not crash the page header or tree. Actual: formatDate(invalid) throws
    // RangeError while building the tooltip, and the label reads "Прострочено NaN днів" before that.
    it("does not throw for an unparsable due date", () => {
        expect(() => getFreshness({ stale: true, reviewIntervalDays: 7, reviewDueAt: "not-a-date" })).not.toThrow();
    });
});

describe("getFreshness: pages within their review interval", () => {
    it("is green with the verification date when verified", () => {
        const fresh = getFreshness({ stale: false, reviewIntervalDays: 90, verifiedAt: "2026-10-01T09:00:00Z" });
        expect(fresh?.tone).toBe("green");
        expect(fresh?.label).toMatch(/^Перевірено .*2026/);
    });

    it("is a neutral grey when an interval is set but the page was never verified and is not yet due", () => {
        expect(getFreshness({ stale: false, reviewIntervalDays: 30, verifiedAt: null })).toEqual({
            tone: "gray",
            label: "Ще не перевірено",
        });
    });

    it("has no badge without a review interval", () => {
        expect(getFreshness({ stale: false, reviewIntervalDays: null, verifiedAt: null })).toBeNull();
        expect(getFreshness({ stale: false })).toBeNull();
    });

    it("a due date in the future is not overdue", () => {
        expect(getFreshness({ stale: false, reviewIntervalDays: 7, reviewDueAt: fromNow(2 * DAY) })?.tone).not.toBe("red");
    });
});

import { describe, expect, it } from "vitest";
import { daysFromNow, endOfDayIso, formatDate, formatDateTime, formatFileSize, formatRelative, pluralUk } from "../../web/src/format.js";
import { formatShortTime } from "../../web/src/components/home/shortTime.js";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("pluralUk: Ukrainian plural forms", () => {
    const forms = (n: number) => pluralUk(n, "день", "дні", "днів");

    it.each([
        [0, "днів"],
        [1, "день"],
        [2, "дні"],
        [3, "дні"],
        [4, "дні"],
        [5, "днів"],
        [11, "днів"],
        [12, "днів"],
        [14, "днів"],
        [15, "днів"],
        [21, "день"],
        [22, "дні"],
        [25, "днів"],
        [101, "день"],
        [111, "днів"],
        [112, "днів"],
        [121, "день"],
    ])("%i -> %s", (n, expected) => {
        expect(forms(n)).toBe(expected);
    });
});

// The counted nouns used in the sheet import preview («Показано 2 з 2 рядків») and in the chart editor paste note.
describe("pluralUk: nouns counted after «з» or in a paste note", () => {
    it.each([
        [0, "рядків"],
        [1, "рядка"],
        [2, "рядків"],
        [4, "рядків"],
        [5, "рядків"],
        [11, "рядків"],
        [21, "рядка"],
        [22, "рядків"],
        [24, "рядків"],
        [25, "рядків"],
        [101, "рядка"],
    ])("after з: %i -> %s", (n, expected) => {
        expect(pluralUk(n, "рядка", "рядків", "рядків")).toBe(expected);
    });

    it.each([
        [1, "рядок"],
        [2, "рядки"],
        [5, "рядків"],
        [21, "рядок"],
    ])("table rows: %i -> %s", (n, expected) => {
        expect(pluralUk(n, "рядок", "рядки", "рядків")).toBe(expected);
    });

    it.each([
        [1, "ряд"],
        [2, "ряди"],
        [5, "рядів"],
        [21, "ряд"],
    ])("chart series: %i -> %s", (n, expected) => {
        expect(pluralUk(n, "ряд", "ряди", "рядів")).toBe(expected);
    });
});

describe("formatRelative", () => {
    it("says щойно for anything within a minute", () => {
        expect(formatRelative(ago(30_000))).toBe("щойно");
    });

    it("returns a dash for a missing value", () => {
        expect(formatRelative(null)).toBe("—");
        expect(formatRelative(undefined)).toBe("—");
        expect(formatRelative("")).toBe("—");
    });

    // Expected: an unparsable timestamp renders like a missing one. Actual: Intl.RelativeTimeFormat.format(NaN) throws
    // RangeError, and the exception propagates into the React render of AuditTab, PageHistoryTab, etc.
    it("does not throw on an unparsable timestamp", () => {
        expect(() => formatRelative("not-a-date")).not.toThrow();
        expect(formatRelative("not-a-date")).toBe("—");
    });
});

describe("formatDate and formatDateTime", () => {
    it("format a valid timestamp", () => {
        expect(formatDate("2026-10-16T10:00:00Z")).toMatch(/2026/);
        expect(formatDateTime("2026-10-16T10:00:00Z")).toMatch(/2026/);
    });

    it("return a dash for a missing value", () => {
        expect(formatDate(null)).toBe("—");
        expect(formatDateTime(undefined)).toBe("—");
    });

    // Expected: no throw, dash. Actual: Intl.DateTimeFormat.format(Invalid Date) throws RangeError.
    it("do not throw on an unparsable date", () => {
        expect(() => formatDate("2026-13-99")).not.toThrow();
        expect(() => formatDateTime("garbage")).not.toThrow();
    });
});

describe("daysFromNow", () => {
    it("counts whole elapsed days for past dates", () => {
        expect(daysFromNow(ago(2.5 * DAY))).toBe(2);
        expect(daysFromNow(ago(3 * DAY + HOUR))).toBe(3);
    });

    it("is negative for future dates (floor of the elapsed fraction)", () => {
        expect(daysFromNow(new Date(Date.now() + 1.5 * DAY).toISOString())).toBe(-2);
    });
});

describe("endOfDayIso: a date-input value becomes the last second of that local day", () => {
    it.each(["2026-03-29", "2026-10-25", "2026-02-28", "2028-02-29", "2026-12-31"])(
        "keeps the local calendar day for %s (DST-safe)",
        (ymd) => {
            const local = new Date(endOfDayIso(ymd));
            const [y, m, d] = ymd.split("-").map(Number);
            expect(local.getFullYear()).toBe(y);
            expect(local.getMonth()).toBe(m - 1);
            expect(local.getDate()).toBe(d);
            expect(local.getHours()).toBe(23);
            expect(local.getMinutes()).toBe(59);
            expect(local.getSeconds()).toBe(59);
        },
    );
});

describe("formatFileSize", () => {
    it.each([
        [0, "0 Б"],
        [512, "512 Б"],
        [1024, "1.0 КБ"],
        [1536, "1.5 КБ"],
        [2 * 1024 * 1024, "2.0 МБ"],
    ])("%i bytes -> %s", (bytes, expected) => {
        expect(formatFileSize(bytes)).toBe(expected);
    });

    // Expected: "1.0 МБ". Actual: "1024.0 КБ", because the unit is chosen before rounding.
    it("moves to the next unit when rounding reaches 1024", () => {
        expect(formatFileSize(1024 * 1024 - 1)).toBe("1.0 МБ");
    });
});

describe("formatShortTime", () => {
    // A no-break space (U+00A0) between a number and its unit, so the pair never wraps onto two lines.
    const NBSP = String.fromCharCode(0xa0);

    it("keeps the number and the unit together", () => {
        expect(formatShortTime(ago(5 * 60_000))).toBe(`5${NBSP}хв`);
        expect(formatShortTime(ago(2 * HOUR))).toBe(`2${NBSP}год`);
    });

    it("has no plain space in a dated value", () => {
        const dated = formatShortTime(ago(10 * DAY));
        expect(dated).toContain(NBSP);
        expect(dated).not.toContain(" ");
    });
});

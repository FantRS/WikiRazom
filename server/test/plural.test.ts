import { describe, expect, it } from "vitest";
import { pluralUk } from "../src/plural.js";

// [count, form for days, form for characters]: the teens (11-14, 111-114) take the last form, the rest follow the last digit.
const CASES: [number, string, string][] = [
    [0, "днів", "символів"],
    [1, "день", "символ"],
    [2, "дні", "символи"],
    [5, "днів", "символів"],
    [8, "днів", "символів"],
    [11, "днів", "символів"],
    [12, "днів", "символів"],
    [14, "днів", "символів"],
    [21, "день", "символ"],
    [22, "дні", "символи"],
    [24, "дні", "символи"],
    [25, "днів", "символів"],
    [111, "днів", "символів"],
    [121, "день", "символ"],
    [36_500, "днів", "символів"],
];

describe("pluralUk on the server: Ukrainian plural forms", () => {
    it.each(CASES)("%i takes the matching form", (n, days, chars) => {
        expect(pluralUk(n, "день", "дні", "днів")).toBe(days);
        expect(pluralUk(n, "символ", "символи", "символів")).toBe(chars);
    });
});

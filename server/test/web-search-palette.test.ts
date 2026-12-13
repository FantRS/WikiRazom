import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SearchResult } from "../src/contract.js";
import { defaultRowIndex, enterMayRun, paletteAnnouncement, resultForTerm } from "../../web/src/components/paletteSearch.js";

// The command palette (web/src/components/SearchModal.tsx). Its rules live in paletteSearch.ts and are tested here;
// the component wiring is checked against its source, since no browser runs in these tests.

const found = (total: number, suggestion: string | null = null): SearchResult => ({ hits: [], suggestion, total, tookMs: 3 });

describe("resultForTerm: an answer shows only for the query and space it was asked for", () => {
    it("returns the answer for the same term and space", () => {
        const data = found(2);
        expect(resultForTerm({ term: "деплой", spaceId: null, data }, "деплой", null)).toBe(data);
    });

    it("hides the answer for an older query, so Enter cannot open a page of the previous term", () => {
        // 'Бю' answered late, after the person already typed 'Бюджет 2026': its hits must not be shown or run.
        const tagged = { term: "Бю", spaceId: null, data: found(4) };
        expect(resultForTerm(tagged, "Бюджет 2026", null)).toBeNull();
    });

    it("hides the answer when the space differs", () => {
        const tagged = { term: "API", spaceId: "space-a", data: found(1) };
        expect(resultForTerm(tagged, "API", "space-b")).toBeNull();
        expect(resultForTerm(tagged, "API", null)).toBeNull();
    });

    it("has nothing to show without a query or without an answer", () => {
        expect(resultForTerm(null, "API", null)).toBeNull();
        expect(resultForTerm({ term: "", spaceId: null, data: found(0) }, "", null)).toBeNull();
    });
});

describe("defaultRowIndex: the highlight starts on the first page result, not on the AI row", () => {
    it("skips the AI row when page results follow it", () => {
        expect(defaultRowIndex([{ ai: true }, {}, {}])).toBe(1);
    });

    it("skips the AI row when a typo suggestion follows it", () => {
        expect(defaultRowIndex([{ ai: true }, {}])).toBe(1);
    });

    it("is the first row when there is no AI row", () => {
        expect(defaultRowIndex([{}, {}])).toBe(0);
    });

    it("falls back to the AI row only when it is the sole row, and is 0 for an empty list", () => {
        expect(defaultRowIndex([{ ai: true }])).toBe(0);
        expect(defaultRowIndex([])).toBe(0);
    });
});

describe("enterMayRun: Enter opens the highlighted row and never starts AI by accident", () => {
    it("opens a page result once the search for the term has answered", () => {
        expect(enterMayRun({}, false, false)).toBe(true);
    });

    it("waits while the search for the current term is pending", () => {
        expect(enterMayRun({}, false, true)).toBe(false);
    });

    it("does not run the AI row when the person has not moved onto it", () => {
        expect(enterMayRun({ ai: true }, false, false)).toBe(false);
    });

    it("runs the AI row once the person moved the highlight onto it", () => {
        expect(enterMayRun({ ai: true }, true, false)).toBe(true);
    });

    it("waits for the AI row too while the search is pending", () => {
        expect(enterMayRun({ ai: true }, true, true)).toBe(false);
    });

    it("has nothing to run without a row", () => {
        expect(enterMayRun(undefined, false, false)).toBe(false);
    });
});

describe("paletteAnnouncement: what a screen reader hears about the search", () => {
    const answered = { term: "деплой", loading: false, error: null, total: 3 };

    it("says nothing without a query", () => {
        expect(paletteAnnouncement({ ...answered, term: "" })).toBe("");
    });

    it("says that it is searching while the answer is pending", () => {
        expect(paletteAnnouncement({ ...answered, loading: true, total: null })).toBe("Шукаємо…");
    });

    it("says nothing yet when there is no answer for the term", () => {
        expect(paletteAnnouncement({ ...answered, total: null })).toBe("");
    });

    it("reports a failed search with its message", () => {
        expect(paletteAnnouncement({ ...answered, error: "Немає зв'язку з сервером", total: null })).toBe("Немає зв'язку з сервером");
    });

    it("announces an empty result", () => {
        expect(paletteAnnouncement({ ...answered, total: 0 })).toBe("Нічого не знайдено");
    });

    it.each([
        [1, "1 результат"],
        [2, "2 результати"],
        [5, "5 результатів"],
        [11, "11 результатів"],
        [21, "21 результат"],
    ])("counts %i match(es) in Ukrainian as %s", (total, text) => {
        expect(paletteAnnouncement({ ...answered, total })).toBe(text);
    });
});

describe("SearchModal wiring: the dialog is named, results are announced, Enter goes through the guard", () => {
    const source = readFileSync(fileURLToPath(new URL("../../web/src/components/SearchModal.tsx", import.meta.url)), "utf8");

    it("names the dialog itself, on the section that carries role=dialog", () => {
        expect(source).toMatch(/<Modal\.Content\b[^>]*aria-label="Пошук і команди"/);
    });

    it("announces the search status through a polite live region", () => {
        expect(source).toContain('<VisuallyHidden role="status" aria-live="polite">');
        expect(source).toContain("paletteAnnouncement({ term, loading, error, total: current?.total ?? null })");
    });

    it("takes hits only from the answer for the current term and space", () => {
        expect(source).toContain("resultForTerm(result, term, spaceId)");
        expect(source).not.toMatch(/hasQuery \? \(result\?\.hits/);
    });

    it("runs Enter through enterMayRun, which waits for a pending search", () => {
        expect(source).toContain("enterMayRun(row, cursor !== null, loading)");
    });

    it("starts the highlight on the default row instead of index 0", () => {
        expect(source).toContain("cursor === null ? defaultRowIndex(flat) : Math.min(cursor, Math.max(rowCount - 1, 0))");
    });
});

import { describe, expect, it } from "vitest";
import { csvFileName } from "../../web/src/components/table/csv.js";
import { LOAD_AHEAD_ROWS, shouldAutoLoadMore, type AutoLoadState } from "../../web/src/components/table/paging.js";

/** A long list scrolled to within the load-ahead window of its last loaded row, with more rows on the server. */
const nearEnd: AutoLoadState = {
    virtualize: true,
    hasMore: true,
    loadingMore: false,
    loadFailed: false,
    scrollable: true,
    rowCount: 50,
    lastIndex: 50 - LOAD_AHEAD_ROWS,
};

describe("shouldAutoLoadMore: infinite list paging", () => {
    it("loads the next page when a scrollable list is near its last loaded row", () => {
        expect(shouldAutoLoadMore(nearEnd)).toBe(true);
    });

    it("waits while the user is still far from the last loaded row", () => {
        expect(shouldAutoLoadMore({ ...nearEnd, lastIndex: 10 })).toBe(false);
        expect(shouldAutoLoadMore({ ...nearEnd, lastIndex: 50 - LOAD_AHEAD_ROWS - 1 })).toBe(false);
    });

    it("does not load while a page is already in flight", () => {
        expect(shouldAutoLoadMore({ ...nearEnd, loadingMore: true })).toBe(false);
    });

    it("does not load when the list has no more rows on the server", () => {
        expect(shouldAutoLoadMore({ ...nearEnd, hasMore: false })).toBe(false);
    });

    it("does not load when the list fits its scroll box, because the user cannot reach its end", () => {
        expect(shouldAutoLoadMore({ ...nearEnd, scrollable: false })).toBe(false);
    });

    it("does not page lists that are not virtualized, and does nothing for an empty list", () => {
        expect(shouldAutoLoadMore({ ...nearEnd, virtualize: false })).toBe(false);
        expect(shouldAutoLoadMore({ ...nearEnd, rowCount: 0, lastIndex: -1 })).toBe(false);
    });

    it("stays paused after a failed page, so a failing endpoint is not called again in a loop", () => {
        // The request fails: loadingMore drops back to false, which used to re-run the effect at once.
        expect(shouldAutoLoadMore({ ...nearEnd, loadingMore: false, loadFailed: true })).toBe(false);
    });

    it("resumes only after an explicit retry succeeds and the list is still near its end", () => {
        let state: AutoLoadState = nearEnd;
        expect(shouldAutoLoadMore(state)).toBe(true);

        // Auto-load starts a request, which then fails.
        state = { ...state, loadingMore: true };
        expect(shouldAutoLoadMore(state)).toBe(false);
        state = { ...state, loadingMore: false, loadFailed: true };
        expect(shouldAutoLoadMore(state)).toBe(false);

        // The footer "Повторити" clears the error and starts a request; it is still in flight.
        state = { ...state, loadingMore: true, loadFailed: false };
        expect(shouldAutoLoadMore(state)).toBe(false);

        // The retry succeeds: rows grow and the user is still near the new end, so paging continues.
        state = { ...state, loadingMore: false, rowCount: 100, lastIndex: 100 - LOAD_AHEAD_ROWS };
        expect(shouldAutoLoadMore(state)).toBe(true);
    });
});

describe("csvFileName: export of a partly loaded list", () => {
    it("names an export of a list that still has rows to load as partial", () => {
        expect(csvFileName("audit", "2026-10-20", true)).toBe("audit-partial-2026-10-20.csv");
    });

    it("keeps the plain name when every row is in the export", () => {
        expect(csvFileName("audit", "2026-10-20", false)).toBe("audit-2026-10-20.csv");
    });
});

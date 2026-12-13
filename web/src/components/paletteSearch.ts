import type { SearchResult } from "../api";
import { pluralUk } from "../format";

// Pure rules of the command palette (SearchModal.tsx), kept out of the component so they can be tested without a DOM.

/** A server answer together with the query and space it was asked for. */
export interface TaggedSearchResult {
    term: string;
    spaceId: string | null;
    data: SearchResult;
}

/** The answer for exactly this term and space, or null while it is pending or belongs to an older query. */
export function resultForTerm(tagged: TaggedSearchResult | null, term: string, spaceId: string | null): SearchResult | null {
    if (!tagged || !term) return null;
    return tagged.term === term && tagged.spaceId === spaceId ? tagged.data : null;
}

/** What the highlight rules need to know about a row. */
export interface PaletteRowFlags {
    /** The AI row: starts a paid request. */
    ai?: boolean;
    /** A command: local and final, so it never waits for the page search. */
    command?: boolean;
    /** A command matched loosely (inside a word, or letters in order). */
    weak?: boolean;
    /** Ends the session (logout): runs only after the person moved onto it. */
    confirm?: boolean;
}

/**
 * Index of the row that is highlighted until the person moves the highlight. A strong row comes first: a page result or
 * a command matched by its start. Otherwise the first row Enter may reach. The AI row and the logout row are never the
 * default, and 0 is returned only when there is no such row.
 */
export function defaultRowIndex(rows: readonly PaletteRowFlags[]): number {
    const strong = rows.findIndex((row) => !row.ai && !row.weak && !row.confirm);
    if (strong !== -1) return strong;
    const reachable = rows.findIndex((row) => !row.ai && !row.confirm);
    return reachable === -1 ? 0 : reachable;
}

/**
 * Whether Enter may run a row. The AI row and the logout row run only after the person moved the highlight onto them.
 * Commands run at once; a page row waits while the search for the current term is pending, because the page rows are
 * not final until it answers.
 */
export function enterMayRun(row: PaletteRowFlags | undefined, movedByPerson: boolean, loading: boolean): boolean {
    if (!row) return false;
    if ((row.ai || row.confirm) && !movedByPerson) return false;
    if (row.command) return true;
    return !loading;
}

/** What the screen-reader status region says about the search. Empty when there is no query or nothing to say yet. */
export function paletteAnnouncement(state: { term: string; loading: boolean; error: string | null; total: number | null }): string {
    if (!state.term) return "";
    if (state.error) return state.error;
    if (state.loading) return "Шукаємо…";
    if (state.total === null) return "";
    if (state.total === 0) return "Нічого не знайдено";
    return `${state.total} ${pluralUk(state.total, "результат", "результати", "результатів")}`;
}

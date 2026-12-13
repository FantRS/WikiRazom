/** Rows from the end of the loaded list at which the next page starts loading. */
export const LOAD_AHEAD_ROWS = 10;

export interface AutoLoadState {
    /** Only virtualized (long) lists page by scrolling. */
    virtualize: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    /** The last request for more rows failed. Auto-loading waits for an explicit retry, so a failing endpoint is not called in a loop. */
    loadFailed: boolean;
    /** The list overflows its scroll box. A list that fits never scrolls, so the user cannot reach its end. */
    scrollable: boolean;
    rowCount: number;
    lastIndex: number;
}

/** Whether the next page should load by itself right now. */
export function shouldAutoLoadMore(state: AutoLoadState): boolean {
    if (!state.virtualize || !state.hasMore || state.loadingMore || state.loadFailed || !state.scrollable) return false;
    return state.rowCount > 0 && state.lastIndex >= state.rowCount - LOAD_AHEAD_ROWS;
}

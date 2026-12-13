/*
 * A route chunk can fail to import in two ways: a deploy replaced the hashed file while the tab was open, or the request
 * was dropped. The browser rejects the import with an engine-specific message. Nothing here touches the DOM, so the
 * server test suite can import it directly.
 */

const CHUNK_LOAD_MESSAGE =
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (?:CSS )?chunk \S+ failed|ChunkLoadError/i;

/** The history-state key that records when this history entry last reloaded itself after a chunk error. */
const RELOAD_STAMP = "chunkReloadAt";

/** At most one automatic reload per history entry inside this window, so a chunk that stays broken cannot loop. */
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

/** True when the error is a failed chunk import rather than an error thrown by page code. */
export function isChunkLoadError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    return CHUNK_LOAD_MESSAGE.test(message);
}

function asRecord(state: unknown): Record<string, unknown> {
    return typeof state === "object" && state !== null && !Array.isArray(state) ? (state as Record<string, unknown>) : {};
}

/** True when this history entry already reloaded for a chunk error within the window. */
export function reloadedRecently(historyState: unknown, now: number): boolean {
    const at = asRecord(historyState)[RELOAD_STAMP];
    return typeof at === "number" && now - at >= 0 && now - at < CHUNK_RELOAD_WINDOW_MS;
}

/** The history state to store before reloading. The router's own keys (idx, key, usr) are kept, so back and forward still work. */
export function withReloadStamp(historyState: unknown, now: number): Record<string, unknown> {
    return { ...asRecord(historyState), [RELOAD_STAMP]: now };
}

/*
 * Local drafts of page edits. The editor saves the text of a page in this browser every few seconds, so a reload or a
 * closed tab does not lose the work. A draft is a per-viewer convenience: it is never sent to the server or shared.
 * Drafts are keyed by the account that wrote them, so the next person who signs in on this browser never sees them.
 * Every access is wrapped: private windows and blocked site data make the storage throw, and the editor works without it.
 */

export interface EditorDraft {
    title: string;
    markdown: string;
    /** ISO time of the save. */
    savedAt: string;
    /** Page version the draft was started from. */
    baseVersion: number;
}

const PREFIX = "wikirazom:editor-draft:";

function draftKey(userId: string, pageId: string): string {
    return `${PREFIX}${userId}:${pageId}`;
}

function isDraft(value: unknown): value is EditorDraft {
    if (typeof value !== "object" || value === null) return false;
    const draft = value as Record<string, unknown>;
    return (
        typeof draft.title === "string" &&
        typeof draft.markdown === "string" &&
        typeof draft.savedAt === "string" &&
        typeof draft.baseVersion === "number"
    );
}

/** The saved draft of a page written by this account, or null when there is none or it cannot be read. */
export function readDraft(userId: string, pageId: string): EditorDraft | null {
    try {
        const raw = window.localStorage.getItem(draftKey(userId, pageId));
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return isDraft(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** Drafts saved longer ago than this are dropped when the browser has no room for another one. */
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Saves the draft of a page for this account. Returns false when the browser refused the write, which is usually a full
 * storage. Then the drafts that are older than DRAFT_MAX_AGE_MS are dropped and the write is tried once more. Recent drafts
 * are kept: the caller reports the failed save instead of silently losing other work.
 */
export function writeDraft(userId: string, pageId: string, draft: EditorDraft): boolean {
    const key = draftKey(userId, pageId);
    const value = JSON.stringify(draft);
    if (trySetDraft(key, value)) return true;
    if (dropStaleDrafts(key) === 0) return false;
    return trySetDraft(key, value);
}

function trySetDraft(key: string, value: string): boolean {
    try {
        window.localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

/** Removes the drafts, other than `keepKey`, that are older than DRAFT_MAX_AGE_MS or cannot be read. Returns how many went. */
function dropStaleDrafts(keepKey: string): number {
    let removed = 0;
    try {
        const storage = window.localStorage;
        const keys: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key !== null && key.startsWith(PREFIX) && key !== keepKey) keys.push(key);
        }
        const now = Date.now();
        for (const key of keys) {
            if (!isStale(storage.getItem(key), now)) continue;
            storage.removeItem(key);
            removed += 1;
        }
    } catch {
        // Storage that cannot be read has nothing to drop.
    }
    return removed;
}

function isStale(raw: string | null, now: number): boolean {
    try {
        const parsed: unknown = JSON.parse(raw ?? "");
        if (!isDraft(parsed)) return true;
        const savedAt = Date.parse(parsed.savedAt);
        return !Number.isFinite(savedAt) || now - savedAt > DRAFT_MAX_AGE_MS;
    } catch {
        return true;
    }
}

/** Removes the draft of a page, e.g. after its changes were saved to the server. */
export function clearDraft(userId: string, pageId: string): void {
    try {
        window.localStorage.removeItem(draftKey(userId, pageId));
    } catch {
        // Nothing to clear when the storage is unavailable.
    }
}

/**
 * Removes the drafts saved before drafts were keyed by account: their key has no account part, so nobody can tell whose
 * text they hold, and they are never read again. Safe to run at every start: keyed drafts are left alone.
 */
export function purgeUnownedDrafts(): void {
    try {
        const storage = window.localStorage;
        const unowned: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key?.startsWith(PREFIX) && !key.slice(PREFIX.length).includes(":")) unowned.push(key);
        }
        for (const key of unowned) storage.removeItem(key);
    } catch {
        // Nothing to purge when the storage is unavailable.
    }
}

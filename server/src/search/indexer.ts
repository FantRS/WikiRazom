/**
 * Search indexing outside the write transaction. A write commits its page and calls scheduleIndex(db, id); this module
 * indexes the page a few tens of milliseconds later, in small batches, on one worker per database.
 *
 * - Dedupe: a page id is queued once however many writes touch it.
 * - Retry: a batch that fails, or a page not visible yet, is retried after a short delay (MAX_ATTEMPTS, then the sweep).
 * - Typo dictionary (search_terms): counts are collected in memory (at most MAX_BUFFERED_TERMS distinct words) and written
 *   every TERM_FLUSH_MS in one sorted batch INSERT ... ON CONFLICT. A word the index cannot hold is skipped, not retried
 *   forever (see writeTermCounts). No request path writes search_terms, so there are no row-lock waits on it.
 * - Sweep: every SWEEP_MS, pages whose search_indexed_at differs from updated_at (a crash or a lost batch) are queued.
 *   The sweep also runs once when the database's first services object is created, so a restart catches up.
 * - Eventual consistency: a write is searchable within about DEBOUNCE_MS + one batch. Tests and callers that need
 *   read-your-writes call flushSearchIndex(). On shutdown, call flushSearchIndex() before closing the database.
 */
import type { Db } from "../db.js";
import { bumpTerms, indexBatch } from "./store.js";

export const DEBOUNCE_MS = 20;
export const BATCH = 50;
export const TERM_FLUSH_MS = 1_000;
export const SWEEP_MS = 30_000;
export const RETRY_MS = 200;
export const MAX_ATTEMPTS = 10;
/** Most distinct words buffered for the typo dictionary. While writes fail, a new word past this is not counted. */
export const MAX_BUFFERED_TERMS = 50_000;

interface State {
    db: Db;
    /** Ids waiting for the worker. */
    pending: Set<string>;
    /** Ids that failed or were not visible yet, retried after RETRY_MS. */
    retry: Map<string, number>;
    /** Failed attempts per id, kept across retries and cleared once the page is indexed. */
    attempts: Map<string, number>;
    timer?: ReturnType<typeof setTimeout>;
    retryTimer?: ReturnType<typeof setTimeout>;
    running?: Promise<void>;
    terms: Map<string, number>;
    termTimer?: ReturnType<typeof setTimeout>;
    sweep?: ReturnType<typeof setInterval>;
    initialSweep?: ReturnType<typeof setTimeout>;
    stopped?: boolean;
}

const states = new WeakMap<Db, State>();
const live = new Set<State>();

function stateOf(db: Db): State {
    const existing = states.get(db);
    if (existing) return existing;
    const s: State = { db, pending: new Set(), retry: new Map(), attempts: new Map(), terms: new Map() };
    states.set(db, s);
    live.add(s);
    s.sweep = setInterval(() => void sweepOnce(s), SWEEP_MS);
    s.sweep.unref?.();
    // Startup catch-up: runs soon after the first use, not only after the first interval.
    s.initialSweep = setTimeout(() => void sweepOnce(s), 1_000);
    s.initialSweep.unref?.();
    return s;
}

/** Starts the indexer for a database (idempotent). Called by createServices. */
export function startSearchIndexer(db: Db): void {
    stateOf(db);
}

/** Queues pages for indexing. Call after the write that changed them has committed (or from a non-transaction caller). */
export function scheduleIndex(db: Db, pageIds: readonly string[] | string): void {
    const s = stateOf(db);
    for (const id of typeof pageIds === "string" ? [pageIds] : pageIds) s.pending.add(id);
    kick(s);
}

/** Після закриття бази її черга і таймери більше не потрібні. Незавершені сторінки підбере наступний запуск. */
export async function stopSearchIndexer(db: Db): Promise<void> {
    const s = states.get(db);
    if (!s) return;
    s.stopped = true;
    live.delete(s);
    states.delete(db);
    clearTimeout(s.initialSweep);
    clearInterval(s.sweep);
    clearTimeout(s.timer);
    clearTimeout(s.retryTimer);
    clearTimeout(s.termTimer);
    s.pending.clear();
    await s.running;
}

function kick(s: State): void {
    if (s.stopped) return;
    if (s.timer || s.running || s.pending.size === 0) return;
    s.timer = setTimeout(() => {
        s.timer = undefined;
        void run(s);
    }, DEBOUNCE_MS);
    s.timer.unref?.();
}

function run(s: State): Promise<void> {
    if (!s.running) {
        s.running = pump(s).finally(() => {
            s.running = undefined;
            if (s.pending.size > 0) kick(s);
        });
    }
    return s.running;
}

async function pump(s: State): Promise<void> {
    while (s.pending.size > 0) {
        const batch = [...s.pending].slice(0, BATCH);
        for (const id of batch) s.pending.delete(id);
        try {
            const out = await s.db.tx((t) => indexBatch(t, batch));
            for (const id of batch) if (!out.missing.includes(id)) s.attempts.delete(id);
            if (out.missing.length > 0) requeue(s, out.missing);
            bufferTermCounts(s.terms, out.counts);
            scheduleTermFlush(s);
        } catch (err) {
            console.error("search indexing failed; retrying", err);
            requeue(s, batch);
        }
    }
}

/**
 * Puts ids back for a later attempt. Attempts are counted per id in `attempts`, which survives the move back to the
 * queue; after MAX_ATTEMPTS the id is dropped (a deleted page, or one the sweep will find later).
 */
function requeue(s: State, ids: readonly string[]): void {
    if (s.stopped) return;
    for (const id of ids) {
        const n = (s.attempts.get(id) ?? 0) + 1;
        if (n > MAX_ATTEMPTS) {
            s.attempts.delete(id);
            continue;
        }
        s.attempts.set(id, n);
        s.retry.set(id, n);
    }
    if (s.retry.size === 0 || s.retryTimer) return;
    s.retryTimer = setTimeout(() => {
        s.retryTimer = undefined;
        for (const id of s.retry.keys()) s.pending.add(id);
        s.retry.clear();
        kick(s);
    }, RETRY_MS);
    s.retryTimer.unref?.();
}

function scheduleTermFlush(s: State): void {
    if (s.stopped || s.termTimer || s.terms.size === 0) return;
    s.termTimer = setTimeout(() => {
        s.termTimer = undefined;
        void flushTerms(s);
    }, TERM_FLUSH_MS);
    s.termTimer.unref?.();
}

/** Writes the buffered term counts. Counts that failed for a transient reason go back into the buffer. */
async function flushTerms(s: State): Promise<void> {
    if (s.terms.size === 0) return;
    const counts = s.terms;
    s.terms = new Map();
    const out = await writeTermCounts(s.db, counts);
    if (s.stopped) return;
    if (out.dropped > 0) console.error(`search dictionary: skipped ${out.dropped} word(s) the index cannot hold`);
    if (out.failed) {
        console.error("search dictionary flush failed; keeping counts", out.failed.error);
        bufferTermCounts(s.terms, out.failed.unwritten);
        scheduleTermFlush(s);
    }
}

/** Adds counts to the buffer. A new word past MAX_BUFFERED_TERMS is not counted; a word already buffered still is. */
export function bufferTermCounts(buffer: Map<string, number>, counts: ReadonlyMap<string, number>): void {
    for (const [term, n] of counts) {
        const seen = buffer.get(term);
        if (seen !== undefined) buffer.set(term, seen + n);
        else if (buffer.size < MAX_BUFFERED_TERMS) buffer.set(term, n);
    }
}

export interface TermWriteResult {
    /** Words skipped because the index cannot hold them. */
    dropped: number;
    /** Set when a transient error stopped the writes: the counts not written yet, and the error. */
    failed?: { unwritten: Map<string, number>; error: unknown };
}

/** SQLSTATE 54000 (program_limit_exceeded): PostgreSQL refuses an index entry over the btree size limit with it. */
function isOversizedKey(err: unknown): boolean {
    return (err as { code?: unknown } | null)?.code === "54000";
}

/**
 * Adds term counts to the typo dictionary. A word too large for the btree key fails the whole INSERT, and then no count
 * in it is written, so the failed batch is written one word at a time: the oversized words are dropped (and counted in
 * `dropped`), the rest are written. Any other error stops the writes, and the counts not yet written come back in `failed`.
 */
export async function writeTermCounts(db: Db, counts: ReadonlyMap<string, number>): Promise<TermWriteResult> {
    try {
        await bumpTerms(db, counts);
        return { dropped: 0 };
    } catch (err) {
        if (!isOversizedKey(err)) return { dropped: 0, failed: { unwritten: new Map(counts), error: err } };
    }
    const entries = [...counts];
    let dropped = 0;
    for (let i = 0; i < entries.length; i++) {
        try {
            await bumpTerms(db, new Map([entries[i]]));
        } catch (err) {
            if (!isOversizedKey(err)) return { dropped, failed: { unwritten: new Map(entries.slice(i)), error: err } };
            dropped++;
        }
    }
    return { dropped };
}

/** Queues the stale pages of one database (updated since they were indexed, or never indexed). */
async function sweepOnce(s: State): Promise<void> {
    try {
        const rows = await s.db.query<{ id: string }>(
            "SELECT id FROM pages WHERE deleted_at IS NULL AND search_stems IS NOT NULL AND search_indexed_at IS DISTINCT FROM updated_at LIMIT 500",
        );
        const never = await s.db.query<{ id: string }>("SELECT id FROM pages WHERE deleted_at IS NULL AND search_stems IS NULL LIMIT 500");
        for (const r of [...rows, ...never]) s.pending.add(r.id);
        kick(s);
    } catch {
        // The database is closed or busy: the next sweep tries again.
    }
}

/**
 * Waits until every queued page is indexed and every term count is written, across all databases in this process.
 * Retries are run now, not after their delay. Use it in tests, and before shutdown.
 */
export async function flushSearchIndex(): Promise<void> {
    for (const s of [...live]) {
        try {
            for (let guard = 0; guard < 1_000; guard++) {
                if (s.timer) {
                    clearTimeout(s.timer);
                    s.timer = undefined;
                }
                if (s.retryTimer) {
                    clearTimeout(s.retryTimer);
                    s.retryTimer = undefined;
                    for (const id of s.retry.keys()) s.pending.add(id);
                    s.retry.clear();
                }
                if (s.running) await s.running;
                if (s.pending.size === 0 && !s.running) break;
                await run(s);
            }
            if (s.termTimer) {
                clearTimeout(s.termTimer);
                s.termTimer = undefined;
            }
            await flushTerms(s);
        } catch {
            // A database that was closed is dropped: nothing more can be written to it.
            live.delete(s);
        }
    }
}

/** Test and shutdown helper: the queue of one database, for assertions. */
export function pendingIndexCount(db: Db): number {
    const s = states.get(db);
    return s ? s.pending.size + s.retry.size : 0;
}

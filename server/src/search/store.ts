/**
 * Search maintenance in the database: the stem columns of pages, the typo dictionary, and the batched backfill of
 * rows written before those columns existed. Every function takes a Db (or a transaction handle) from the caller.
 */
import type { Db } from "../db.js";
import { searchDocument, stem } from "./text.js";

/** Rows per backfill batch: one transaction and one UPDATE per batch, so a large wiki never holds one long lock. */
export const BACKFILL_BATCH = 200;

function tagList(v: unknown): string[] {
    const arr = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(arr) ? arr.map(String) : [];
}

/**
 * Extra text of a page for the index: tags, attachment file names, and the names without their extensions, so that
 * "кошторис" finds "кошторис-квітень.pdf". A file name is also one atom, so the whole name is found too.
 */
export function extraText(tags: string[], files: string[]): string {
    const bases = files.map((f) => f.replace(/\.[^.]+$/, "")).filter((b) => b !== "");
    return [...tags, ...files, ...bases].join("\n");
}

/** Adds one count per term to the typo dictionary. The terms of one statement must be distinct (ON CONFLICT rule). */
export async function bumpTerms(t: Db, counts: ReadonlyMap<string, number>): Promise<void> {
    if (counts.size === 0) return;
    // Sorted keys: concurrent batches take the dictionary rows in one order, so they cannot deadlock.
    const terms = [...counts.keys()].sort();
    const stems = terms.map((w) => stem(w));
    const freqs = terms.map((w) => counts.get(w) ?? 1);
    await t.query(
        `INSERT INTO search_terms (term, stem, freq)
         SELECT u.term, u.stem, u.freq FROM unnest($1::text[], $2::text[], $3::int[]) AS u(term, stem, freq)
         ON CONFLICT (term) DO UPDATE SET freq = search_terms.freq + EXCLUDED.freq`,
        [terms, stems, freqs],
    );
}

/**
 * Recomputes the stem columns of a batch of pages in one transaction, stamping search_indexed_at with each page's own
 * updated_at (in SQL, so no millisecond rounding). The rows are locked with FOR UPDATE SKIP LOCKED: a page that another
 * transaction holds is skipped, never waited for, so a concurrent edit or move waits at most for this short write. A
 * batch that waited while it held other rows could close a wait cycle with a move, create or delete, and PostgreSQL
 * would then abort one side with a deadlock error. Returns the ids that were not indexed (not found live, deleted, not
 * yet committed, or held by another transaction); the caller decides whether to retry them.
 */
export async function indexBatch(t: Db, ids: string[]): Promise<{ missing: string[]; counts: Map<string, number> }> {
    const rows = await t.query<{ id: string; title: string; content_md: string; tags: unknown }>(
        "SELECT id, title, content_md, tags FROM pages WHERE id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED",
        [ids],
    );
    const counts = new Map<string, number>();
    if (rows.length === 0) return { missing: ids, counts };
    const files = await attachmentNames(t, rows.map((r) => r.id));
    const outIds: string[] = [];
    const stems: string[] = [];
    const titles: string[] = [];
    for (const r of rows) {
        const doc = searchDocument(r.title, r.content_md, extraText(tagList(r.tags), files.get(r.id) ?? []));
        outIds.push(r.id);
        stems.push(doc.stems);
        titles.push(doc.titleStems);
        for (const w of doc.terms) counts.set(w, (counts.get(w) ?? 0) + 1);
    }
    await t.query(
        `UPDATE pages p SET search_stems = u.s, title_stems = u.t, search_indexed_at = p.updated_at
         FROM (SELECT unnest($1::text[]) AS id, unnest($2::text[]) AS s, unnest($3::text[]) AS t) u
         WHERE p.id = u.id`,
        [outIds, stems, titles],
    );
    const found = new Set(outIds);
    return { missing: ids.filter((id) => !found.has(id)), counts };
}

/** Live attachment file names of pages, grouped by page id. */
export async function attachmentNames(t: Db, pageIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (pageIds.length === 0) return out;
    const rows = await t.query<{ page_id: string; file_name: string }>(
        "SELECT page_id, file_name FROM attachments WHERE page_id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY created_at, id",
        [pageIds],
    );
    for (const r of rows) {
        const list = out.get(r.page_id);
        if (list) list.push(r.file_name);
        else out.set(r.page_id, [r.file_name]);
    }
    return out;
}

/**
 * Recomputes the stem columns of one page and bumps the typo dictionary. `files` are the attachment names; when
 * omitted they are read from the database. Call inside the transaction that changed the page.
 */
export async function indexPage(t: Db, id: string, title: string, contentMd: string, tags: string[], files?: string[]): Promise<void> {
    const names = files ?? (await attachmentNames(t, [id])).get(id) ?? [];
    const doc = searchDocument(title, contentMd, extraText(tags, names));
    await t.query("UPDATE pages SET search_stems = $2, title_stems = $3 WHERE id = $1", [id, doc.stems, doc.titleStems]);
    await bumpTerms(t, new Map(doc.terms.map((w) => [w, 1] as const)));
}

/** Re-indexes a page from its stored title, body and tags. Used when only its attachments changed. */
export async function refreshSearchIndex(t: Db, pageId: string): Promise<void> {
    const row = await t.one<{ title: string; content_md: string; tags: unknown }>(
        "SELECT title, content_md, tags FROM pages WHERE id = $1",
        [pageId],
    );
    if (row) await indexPage(t, pageId, row.title, row.content_md, tagList(row.tags));
}

/**
 * Fills the stem columns of every page where they are NULL (rows from before the migration). Batches of
 * BACKFILL_BATCH pages, each in its own transaction. Idempotent: a finished row is never touched again. Returns the
 * number of pages filled.
 */
export async function backfillSearchIndex(db: Db, batch = BACKFILL_BATCH): Promise<number> {
    let filled = 0;
    for (;;) {
        const rows = await db.query<{ id: string; title: string; content_md: string; tags: unknown }>(
            "SELECT id, title, content_md, tags FROM pages WHERE search_stems IS NULL LIMIT $1",
            [batch],
        );
        if (rows.length === 0) return filled;
        await db.tx(async (t) => {
            const ids = rows.map((r) => r.id);
            const files = await attachmentNames(t, ids);
            const stems: string[] = [];
            const titles: string[] = [];
            const counts = new Map<string, number>();
            for (const r of rows) {
                const doc = searchDocument(r.title, r.content_md, extraText(tagList(r.tags), files.get(r.id) ?? []));
                stems.push(doc.stems);
                titles.push(doc.titleStems);
                for (const w of doc.terms) counts.set(w, (counts.get(w) ?? 0) + 1);
            }
            await t.query(
                `UPDATE pages p SET search_stems = u.s, title_stems = u.t, search_indexed_at = p.updated_at
                 FROM (SELECT unnest($1::text[]) AS id, unnest($2::text[]) AS s, unnest($3::text[]) AS t) u
                 WHERE p.id = u.id`,
                [ids, stems, titles],
            );
            await bumpTerms(t, counts);
        });
        filled += rows.length;
    }
}

/**
 * Drops the typo dictionary and every stem column, then rebuilds them from the stored text. For admin repair only:
 * searches made while it runs see a partial index.
 */
export async function rebuildSearchIndex(db: Db): Promise<number> {
    await db.tx(async (t) => {
        await t.query("DELETE FROM search_terms");
        await t.query("UPDATE pages SET search_stems = NULL, title_stems = NULL");
    });
    return backfillSearchIndex(db);
}

/**
 * Search core for WikiRazom: re-exports the text, query and snippet modules and provides the ranking function.
 *
 * SQL WIRING (implemented in store.ts for writes and run.ts for reads)
 *
 * 1. Columns on `pages`, set by services.ts on every write that changes title, content_md, tags or attachments:
 *      search_stems  text  -- searchDocument(title, content_md, tags + attachment file names).stems
 *      title_stems   text  -- the same document's titleStems
 *    Indexes: GIN on the stored generated columns search_tsv = strip(to_tsvector('simple', search_stems)) and
 *    title_tsv = strip(to_tsvector('simple', title_stems)). Stripped vectors keep no positions: the stems carry no
 *    phrase positions anyway (phrases are checked by regex), and smaller rows make the scans cheaper.
 *    Stems carry no positions, so quoted phrases are checked with a case-insensitive regex over title and body.
 *    Rows written before the columns existed are filled by backfillSearchIndex (db.ts, in batches, idempotent).
 *
 * 2. Typo dictionary: search_terms(term PK, stem, freq) with a trigram index on term and on stem. Written with
 *    every page write (freq counts writes, which is enough for ordering). A query word whose stems are all absent for
 *    the actor (absent from the dictionary, or, for a non-admin, with no page the actor can read) gets its nearest words
 *    by pg_trgm similarity (>= 0.35, top 12); TypeScript keeps those within Damerau distance 2 that the actor can read,
 *    best 3. A suggestion is offered only when the corrected query has hits the actor can read.
 *
 * 3. Candidates: one query over the matching pages, with readable page ids pushed in as `p.id = ANY(...)` for
 *    non-admins (computed once per request from the access cache), filters bound as parameters, and the top 200 by
 *    ts_rank. The total is a window count over the same rows, so hidden pages are never counted.
 *
 * 4. Ranking: rankScore over the candidates. Per-clause coverage in title and body comes from SQL booleans; tag
 *    coverage, title exactness, typo and layout shares come from TypeScript. The snippet is bestSnippet of the
 *    page's text for the top hits only.
 */

export * from "./text.js";
export * from "./query.js";
export * from "./snippet.js";

/** Per-page features computed after candidate retrieval. Coverage values are fractions of the query clauses. */
export interface RankFeatures {
    /** Share of clauses matched by title stems (0..1). */
    titleCoverage: number;
    /** Share of clauses matched by heading stems (0..1). Headings are not indexed separately yet: 0. */
    headingCoverage: number;
    /** Share of clauses matched anywhere in the body (0..1). */
    bodyCoverage: number;
    /** Share of clauses matched by a tag (0..1). */
    tagCoverage: number;
    /** Share of clauses matched in any field (0..1). Multiplies the whole score. */
    coverage: number;
    /** The normalized title equals the normalized query. */
    titleExact: boolean;
    /** The normalized title starts with the normalized query. */
    titlePrefix: boolean;
    /** Every verbatim atom or quoted phrase of the query occurs in the text. */
    phraseMatch: boolean;
    /** Similarity of the best typo-corrected match (0..1); 0 when no correction was used. */
    typoSimilarity: number;
    /** Rarity of the matched terms (0..1): high when the terms occur in few pages. */
    rarity: number;
    /** Occurrences of matched terms in the body (raw count). */
    bodyHits: number;
    /** Days since the last update. */
    ageDays: number;
    /** The review interval has passed. */
    stale: boolean;
    /** Normalized ts_rank of the body, x / (1 + x) (0..1). Optional: 0 when unknown. */
    bodyRank?: number;
    /** Share of clauses matched only through a typo correction (0..1). Optional. */
    typoPenalty?: number;
    /** Share of clauses matched only through a keyboard-layout or transliteration variant (0..1). Optional. */
    layoutPenalty?: number;
}

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/**
 * Ranking score, higher is better. Designed to be called once per candidate after retrieval; cost is constant.
 * Weights: title 6 per coverage unit, headings 2.5, body 1, tags 3, typo similarity 2, rarity 2, body hits 1 (log),
 * recency 0.5, body rank 2, exact title +8 or prefix +3, phrase +3. Typo share -2 and layout share -1.5 (after the
 * bonuses, never below zero). The sum is multiplied by 0.25 + 0.75 * coverage, and by 0.9 when stale.
 */
export function rankScore(f: RankFeatures): number {
    const coverage = clamp01(f.coverage);
    const hits = Math.min(1, Math.log2(1 + Math.max(0, Number.isFinite(f.bodyHits) ? f.bodyHits : 0)) / 5);
    const recency = Math.exp(-Math.max(0, Number.isFinite(f.ageDays) ? f.ageDays : 0) / 365);
    let score =
        6 * clamp01(f.titleCoverage) +
        2.5 * clamp01(f.headingCoverage) +
        1 * clamp01(f.bodyCoverage) +
        3 * clamp01(f.tagCoverage) +
        2 * clamp01(f.typoSimilarity) +
        2 * clamp01(f.rarity) +
        1 * hits +
        0.5 * recency +
        2 * clamp01(f.bodyRank ?? 0) -
        2 * clamp01(f.typoPenalty ?? 0) -
        1.5 * clamp01(f.layoutPenalty ?? 0);
    if (f.titleExact) score += 8;
    else if (f.titlePrefix) score += 3;
    if (f.phraseMatch) score += 3;
    score = Math.max(0, score);
    score *= 0.25 + 0.75 * coverage;
    if (f.stale) score *= 0.9;
    return score;
}

/**
 * Search execution for one request. The number of database round trips does not depend on how many pages match:
 *
 *   1. dictionary: presence and document frequency of each query stem: one query;
 *   2. access (non-admins only): the readable page ids of the spaces that have a match of any clause, from the
 *      request's access cache: one query plus the cache's per-space cost, paid once per space;
 *   3. readability (non-admins only): a word clause whose only pages are hidden from the actor counts as absent, as a
 *      word unknown to the wiki does. One query decides this for every word clause;
 *   4. typo candidates, only when some word clause is absent: the nearest dictionary words (one query), the spaces
 *      they occur in (access as in 2), and one probe that keeps the candidates the actor can read;
 *   5. candidates: one query over the matching pages with readable ids pushed in as a parameter, returning the top
 *      CANDIDATE_CAP by ts_rank plus a window count of all matches;
 *   6. content: one query for the text of the returned hits (snippets).
 *
 * Ranking is TypeScript (rankScore) over the candidates. Pages the actor cannot read are never in any query result,
 * so they cannot appear in hits, in the total, or in a suggestion. A suggestion names only words the actor can read:
 * each correction is checked against readable pages before it is used.
 *
 * Still global: the typo dictionary has no access information. The near words of a typed word are the
 * TYPO_NEAR_LIMIT dictionary words most similar to it, over all pages, so a readable near word that ranks below that
 * many hidden words is not offered. The document frequencies behind the rarity term of the score are global too.
 */
import type { Db } from "../db.js";
import { type RankFeatures, rankScore } from "./index.js";
import { clauseTsquery, lexemeTsquery, parseQuery, type ParsedQuery, type QueryClause, type QueryLexeme } from "./query.js";
import { bestSnippet } from "./snippet.js";
import { damerauLevenshtein, isAtom, isTypoWord, normalize, stem, suggestCorrections, tokenize } from "./text.js";

/** Candidates kept for ranking. The total is still exact: it is a count over all matches. */
export const CANDIDATE_CAP = 200;
/** Corrections offered per typed word. */
const TYPO_NEAR_TOP = 3;
/** Dictionary words fetched per typed word, before the readability check chooses among them. */
const TYPO_NEAR_LIMIT = 12;
const TYPO_MAX_DISTANCE = 2;
const SNIPPET_CHARS = 240;
const DAY_MS = 86_400_000;
const FALSE_SQL = "FALSE";
const PRIMARY_ORIGINS = new Set(["original", "atom", "phrase"]);
const BASE_FROM = "FROM pages p JOIN spaces s ON s.id = p.space_id";

export type SearchMode = "all" | "any";

export interface SearchRequest {
    query: string;
    mode: SearchMode;
    limit: number;
    spaceId?: string;
    /** Workspace admins see every page: the readable-id filter is skipped. */
    admin: boolean;
    /** Page ids of one space that the actor can read (cached per request); undefined when the space is not visible. */
    readableIds(spaceId: string): Promise<string[] | undefined>;
    /** The same for several spaces in one call (one access check); when absent, readableIds runs once per space. */
    readableIdsMany?(spaceIds: string[]): Promise<Map<string, string[]>>;
}

export interface SearchRow {
    pageId: string;
    spaceId: string;
    spaceKey: string;
    title: string;
    icon: string;
    snippet: string;
    score: number;
    highlights: [number, number][];
    matchedIn: "title" | "body" | "both";
    updatedAt: string;
}

export interface SearchOutcome {
    hits: SearchRow[];
    /** Corrected query, when a typo was corrected and the corrected query has readable hits. */
    suggestion: string | null;
    /** Readable matches of the whole query (not capped by the limit). */
    total: number;
}

// Лише після перевірки прав, ранжування і вибору результатів. Зберігаємо
// тільки короткі фрагменти. Версія рядка змінюється і при фоновій індексації.
type Excerpt = ReturnType<typeof bestSnippet>;
const excerpts = new WeakMap<Db, Map<string, Excerpt>>();
function copyExcerpt(s: Excerpt): Excerpt {
    return {text: s.text, highlights: s.highlights.map(([a,b]) => [a,b])};
}

const emptyOutcome = (): SearchOutcome => ({ hits: [], suggestion: null, total: 0 });

/** Collects query parameters and returns their placeholders in order. */
class Params {
    readonly values: unknown[] = [];
    add(v: unknown): string {
        this.values.push(v);
        return `$${this.values.length}`;
    }
}

/** A condition whose placeholders are added to the given parameters. */
type CondFn = (params: Params) => string;

const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Regex for a phrase: its words in order, any white space between them, any apostrophe form for "'". */
export function phraseRegex(exact: string): string {
    return exact
        .split(" ")
        .filter((w) => w !== "")
        .map((w) => escapeRe(w).replace(/'/g, "['’ʼ`′‘]"))
        .join("\\s+");
}

/**
 * A to_tsquery over a bound string, as a scalar subquery: PostgreSQL evaluates it once per statement instead of once
 * per candidate row (a per-row to_tsquery parse was the main cost of a common-word search).
 */
function tsqueryOf(params: Params, tsq: string): string {
    return `(SELECT to_tsquery('simple', ${params.add(tsq)}))`;
}

/**
 * Pattern for a verbatim atom in the stems text (ILIKE, substring, as the atoms always matched): the stems keep atoms as
 * typed, so ticket ids, e-mails, versions and file names are found there, attachments included.
 */
function atomPattern(atom: string): string {
    return `%${atom.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
}

/** SQL for one lexeme: its stems in the chosen column, plus the verbatim check for phrases and atoms. */
function lexemeCond(lex: QueryLexeme, col: "search_tsv" | "title_tsv", inTitle: boolean, params: Params): string {
    const tsq = lexemeTsquery(lex);
    if (tsq === "") return FALSE_SQL;
    const fts = `p.${col} @@ ${tsqueryOf(params, tsq)}`;
    if (lex.origin === "phrase") {
        const text = inTitle ? "p.title" : "(p.title || ' ' || p.content_md)";
        return `(${fts} AND ${text} ~* ${params.add(phraseRegex(lex.word))})`;
    }
    if (lex.origin === "atom") {
        const pat = params.add(atomPattern(lex.word));
        return inTitle ? `(${fts} OR p.title_stems ILIKE ${pat})` : `(${fts} OR p.search_stems ILIKE ${pat})`;
    }
    return `(${fts})`;
}

/** OR over the alternatives of a clause (or over the lexemes that qualify). FALSE when none can match. */
function orOf(parts: string[]): string {
    const live = parts.filter((p) => p !== FALSE_SQL);
    if (live.length === 0) return FALSE_SQL;
    return live.length === 1 ? live[0] : `(${live.join(" OR ")})`;
}

/** SQL for one clause: the OR of its alternatives. */
function clauseCond(c: QueryClause, col: "search_tsv" | "title_tsv", inTitle: boolean, params: Params): string {
    return orOf(c.lexemes.map((l) => lexemeCond(l, col, inTitle, params)));
}

interface Dictionary {
    /** Document frequency per stem and prefix flag (sum of word write counts). */
    df: Map<string, number>;
    /** Pages in the wiki. */
    pages: number;
    /** Nearest dictionary words per typed word. */
    near: Map<string, { term: string; freq: number }[]>;
    /** Write count per dictionary word. */
    freq: Map<string, number>;
}

const dfKey = (stemText: string, prefix: boolean): string => `${stemText}\u0001${prefix ? 1 : 0}`;

/** Presence and document frequency of every single-stem lexeme of the query, in one query. */
async function loadDictionary(db: Db, clauses: QueryClause[]): Promise<Dictionary> {
    const dict: Dictionary = { df: new Map(), pages: 0, near: new Map(), freq: new Map() };
    const stems: string[] = [];
    const pre: boolean[] = [];
    const seen = new Set<string>();
    for (const c of clauses) {
        for (const l of c.lexemes) {
            if (l.terms.length !== 1 || isAtom(l.terms[0])) continue;
            const key = dfKey(l.terms[0], l.prefix);
            if (seen.has(key)) continue;
            seen.add(key);
            stems.push(l.terms[0]);
            pre.push(l.prefix);
        }
    }
    if (stems.length === 0) return dict;
    const rows = await db.query<{ stem: string; pre: boolean; df: string | number; n: string | number }>(
        `WITH q AS (SELECT u.stem, u.pre FROM unnest($1::text[], $2::boolean[]) AS u(stem, pre))
         SELECT q.stem, q.pre,
                CASE WHEN q.pre THEN (SELECT COALESCE(SUM(st.freq), 0) FROM search_terms st WHERE st.stem LIKE q.stem || '%')
                     ELSE (SELECT COALESCE(SUM(st.freq), 0) FROM search_terms st WHERE st.stem = q.stem) END AS df,
                (SELECT reltuples::float8 FROM pg_class WHERE oid = 'pages'::regclass) AS n
         FROM q`,
        [stems, pre],
    );
    for (const r of rows) {
        dict.df.set(dfKey(r.stem, r.pre), Number(r.df));
        // An estimate from the planner statistics (exact after ANALYZE): good enough for rarity, and cheap.
        dict.pages = Math.max(0, Number(r.n));
    }
    return dict;
}

/** A single-stem lexeme that the dictionary has no document for: no page of the wiki has it. */
function absentIn(dict: Dictionary, l: QueryLexeme): boolean {
    return l.terms.length === 1 && !isAtom(l.terms[0]) && (dict.df.get(dfKey(l.terms[0], l.prefix)) ?? 0) === 0;
}

/**
 * Nearest dictionary words (similarity >= 0.35, top TYPO_NEAR_LIMIT) for the given typed words. One query. The typed
 * word itself is left out: it is never a correction, and keeping it would make the list depend on whether the word
 * exists on pages the actor cannot read.
 */
async function loadNearWords(db: Db, words: string[], dict: Dictionary): Promise<void> {
    if (words.length === 0) return;
    const rows = await db.query<{ word: string; term: string; freq: string | number }>(
        `SELECT q.word, nt.term, nt.freq
         FROM unnest($1::text[]) AS q(word)
         CROSS JOIN LATERAL (
             SELECT st.term, st.freq FROM search_terms st
             WHERE st.term % q.word AND similarity(st.term, q.word) >= 0.35 AND st.term <> q.word
             ORDER BY similarity(st.term, q.word) DESC, st.freq DESC
             LIMIT ${TYPO_NEAR_LIMIT}
         ) nt`,
        [words],
    );
    for (const r of rows) {
        const list = dict.near.get(r.word) ?? [];
        list.push({ term: r.term, freq: Number(r.freq) });
        dict.near.set(r.word, list);
        dict.freq.set(r.term, Number(r.freq));
    }
}

interface Correction {
    clauseIndex: number;
    from: string;
    to: string;
    sim: number;
}

/** A typo alternative for one typed word of an absent clause. */
interface Candidate {
    clauseIndex: number;
    /** The typed word's lexeme (original form) the candidate corrects. */
    orig: QueryLexeme;
    /** The dictionary word, as the user would read it. */
    word: string;
    /** The stem lexeme that the candidate adds to the clause. */
    lexeme: QueryLexeme;
}

const isTypedWord = (l: QueryLexeme): boolean => l.origin === "original" && isTypoWord(l.word);

/** The typo candidates of the absent clauses: the nearest dictionary words of each typed word, nearest first. */
function typoCandidates(parsed: ParsedQuery, absent: ReadonlySet<number>, dict: Dictionary): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    parsed.clauses.forEach((c, index) => {
        if (!absent.has(index)) return;
        for (const orig of c.lexemes.filter(isTypedWord)) {
            const near = dict.near.get(orig.word) ?? [];
            const words = suggestCorrections(orig.word, near.map((n) => n.term), near.length, dict.freq).filter(
                (s) => damerauLevenshtein(orig.word, s, TYPO_MAX_DISTANCE) <= TYPO_MAX_DISTANCE,
            );
            for (const s of words) {
                const sStem = stem(s);
                const key = `${index}\u0001${sStem}`;
                if (seen.has(key) || c.lexemes.some((l) => l.terms[0] === sStem)) continue;
                seen.add(key);
                out.push({ clauseIndex: index, orig, word: s, lexeme: { terms: [sStem], prefix: orig.prefix, origin: "typo", word: s } });
            }
        }
    });
    return out;
}

/**
 * Applies the candidates that the actor can read to the clauses (at most TYPO_NEAR_TOP per typed word, nearest first)
 * and returns them as corrections. A corrected clause is absent for the actor, so none of its original alternatives
 * can match a page the actor reads. They are dropped: a hidden-only alternative would otherwise add its document
 * frequency, which counts hidden pages, to the rarity of the readable hits.
 */
function applyCorrections(parsed: ParsedQuery, cands: Candidate[], readableOk: boolean[]): Correction[] {
    const taken = new Map<QueryLexeme, number>();
    const picked: Candidate[] = [];
    cands.forEach((k, n) => {
        if (!readableOk[n]) return;
        const count = taken.get(k.orig) ?? 0;
        if (count >= TYPO_NEAR_TOP) return;
        taken.set(k.orig, count + 1);
        picked.push(k);
    });
    const corrections: Correction[] = [];
    for (const k of picked) {
        parsed.clauses[k.clauseIndex].lexemes.push(k.lexeme);
        const len = Math.max(k.orig.word.length, k.word.length);
        corrections.push({
            clauseIndex: k.clauseIndex,
            from: k.orig.word,
            to: k.word,
            sim: 1 - damerauLevenshtein(k.orig.word, k.word) / len,
        });
    }
    for (const index of new Set(corrections.map((x) => x.clauseIndex))) {
        const c = parsed.clauses[index];
        c.lexemes = c.lexemes.filter((l) => l.origin === "typo");
    }
    return corrections;
}

/** The raw query with each corrected word replaced by its best correction (first occurrence). Null when nothing changes. */
function suggestionText(raw: string, corrections: Correction[]): string | null {
    const best = new Map<string, string>();
    for (const c of corrections) if (!best.has(c.from)) best.set(c.from, c.to);
    let out = raw;
    for (const [from, to] of best) {
        out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(from)}(?![\\p{L}\\p{N}])`, "iu"), to);
    }
    return out !== raw && normalize(out) !== normalize(raw) ? out.trim() : null;
}

/** Stems of the tags of one page, computed with the index's rules. */
function tagStems(tags: unknown): Set<string> {
    const arr = typeof tags === "string" ? JSON.parse(tags) : tags;
    const out = new Set<string>();
    if (!Array.isArray(arr)) return out;
    for (const t of arr) for (const w of tokenize(String(t))) out.add(stem(w));
    return out;
}

/** Columns of a candidate that do not depend on the query text: the page and its metadata. */
interface WideRow {
    row_stamp?: string;
    id: string;
    space_id: string;
    space_key: string;
    title: string;
    icon: string;
    status: "draft" | "published";
    review_interval_days: number | null;
    verified_at: Date | string | null;
    tags: unknown;
    [column: string]: unknown;
}

/** Phase 1 row: the rank of a match, its update time, and the window count of all matches. */
interface RankRow {
    id: string;
    body_rank: number | string;
    updated_at: Date | string;
    total: number | string;
}

interface CandidateRow extends WideRow {
    body_rank: number | string;
    updated_at: Date | string;
    total: number | string;
}

const toMs = (v: Date | string): number => (v instanceof Date ? v.getTime() : new Date(v).getTime());

/** Normalized body rank in [0, 1): ts_rank is unbounded, so x / (1 + x). */
function normalizeRank(x: number): number {
    return Number.isFinite(x) && x > 0 ? x / (1 + x) : 0;
}

function isStale(r: CandidateRow, now: number): boolean {
    if (r.status !== "published" || r.review_interval_days == null) return false;
    const base = r.verified_at ? toMs(r.verified_at) : toMs(r.updated_at);
    return base + Number(r.review_interval_days) * DAY_MS < now;
}

/** Conditions every query shares: the space, the filters and the exclusions. Their placeholders go to `params`. */
function baseConditions(params: Params, req: SearchRequest, parsed: ParsedQuery): string[] {
    const f = parsed.filters;
    const where: string[] = ["p.deleted_at IS NULL", "s.archived_at IS NULL"];
    if (req.spaceId) where.push(`p.space_id = ${params.add(req.spaceId)}`);
    if (f.spaces.length > 0) where.push(`lower(s.key) = ANY(${params.add(f.spaces)}::text[])`);
    for (const tag of f.tags) {
        where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(p.tags) AS tg(v) WHERE lower(tg.v) = ${params.add(tag)})`);
    }
    if (f.authors.length > 0) {
        const names = params.add(f.authors);
        where.push(
            `(EXISTS (SELECT 1 FROM users u WHERE u.id IN (p.owner_id, p.updated_by_id) AND lower(u.name) = ANY(${names}::text[]))` +
                ` OR EXISTS (SELECT 1 FROM agents a WHERE a.id = p.updated_by_id AND lower(a.name) = ANY(${names}::text[])))`,
        );
    }
    if (f.updatedAfter) where.push(`p.updated_at >= ${params.add(`${f.updatedAfter}T00:00:00Z`)}::timestamptz`);
    if (f.updatedBefore) where.push(`p.updated_at < ${params.add(`${f.updatedBefore}T00:00:00Z`)}::timestamptz`);
    if (f.draft) where.push("p.status = 'draft'");
    if (f.stale) {
        where.push(
            "p.status = 'published' AND p.review_interval_days IS NOT NULL AND COALESCE(p.verified_at, p.updated_at) + p.review_interval_days * interval '1 day' < now()",
        );
    }
    const exclStems = parsed.excluded
        .filter((l) => l.origin === "original" && l.terms.length === 1)
        .map(lexemeTsquery)
        .filter((t) => t !== "");
    if (exclStems.length > 0) {
        where.push(`NOT (p.search_tsv @@ ${tsqueryOf(params, exclStems.join(" | "))})`);
    }
    for (const exact of parsed.excludedAtoms) {
        if (exact.includes(" ")) {
            where.push(`NOT ((p.title || ' ' || p.content_md) ~* ${params.add(phraseRegex(exact))})`);
        } else {
            where.push(`NOT (p.search_stems ILIKE ${params.add(atomPattern(exact))})`);
        }
    }
    return where;
}

/** Spaces that have a page matching the base conditions and any of the given conditions (every page, when none). */
async function spacesOf(db: Db, req: SearchRequest, parsed: ParsedQuery, conds: CondFn[]): Promise<string[]> {
    const params = new Params();
    const where = baseConditions(params, req, parsed);
    if (conds.length > 0) where.push(`(${conds.map((cond) => cond(params)).join(" OR ")})`);
    const rows = await db.query<{ space_id: string }>(`SELECT DISTINCT p.space_id ${BASE_FROM} WHERE ${where.join(" AND ")}`, params.values);
    return rows.map((r) => r.space_id);
}

/**
 * Readable page ids of the spaces collected so far. A space is asked once per request (the request's access cache
 * answers the rest). Admins read every page, so nothing is collected for them.
 */
class Readable {
    readonly ids: string[] = [];
    private readonly asked = new Set<string>();
    private readonly req: SearchRequest;

    constructor(req: SearchRequest) {
        this.req = req;
    }

    private encoded?: string;
    parameter(db: Db): string[] | string {
        if (!db.pooled || this.ids.length < 64) return this.ids;
        if (this.encoded) return this.encoded;
        // Тільки UUID без спецсимволів. Для довільних id кодування лишається драйверу.
        if (!this.ids.every(id => /^[a-f0-9-]{36}$/i.test(id))) return this.ids;
        return this.encoded = "{" + this.ids.join(",") + "}";
    }

    async collect(spaceIds: string[]): Promise<void> {
        this.encoded = undefined;
        if (this.req.admin) return;
        const fresh = [...new Set(spaceIds)].filter((id) => !this.asked.has(id));
        if (fresh.length === 0) return;
        for (const id of fresh) this.asked.add(id);
        if (this.req.readableIdsMany) {
            const bySpace = await this.req.readableIdsMany(fresh);
            for (const list of bySpace.values()) for (const id of list) this.ids.push(id);
            return;
        }
        for (const id of fresh) {
            const list = await this.req.readableIds(id);
            if (list) for (const page of list) this.ids.push(page);
        }
    }
}

/** Collects the readable ids of the spaces that have a match of the conditions. Nothing to collect for admins. */
async function collectReadable(db: Db, req: SearchRequest, parsed: ParsedQuery, readable: Readable, conds: CondFn[]): Promise<void> {
    if (req.admin) return;
    await readable.collect(await spacesOf(db, req, parsed, conds));
}

/**
 * For each condition, whether a page the actor can read matches it: one query for all of them. Non-admins are limited
 * to the readable ids collected so far, so the caller collects the spaces of the conditions first.
 */
async function readableMatches(db: Db, req: SearchRequest, parsed: ParsedQuery, readable: Readable, conds: CondFn[]): Promise<boolean[]> {
    if (conds.length === 0) return [];
    if (!req.admin && readable.ids.length === 0) return conds.map(() => false);
    const params = new Params();
    const base = baseConditions(params, req, parsed);
    if (!req.admin) base.push(`p.id = ANY(${params.add(readable.parameter(db))}::text[])`);
    const probes = conds.map((cond, i) => `EXISTS (SELECT 1 ${BASE_FROM} WHERE ${[...base, cond(params)].join(" AND ")}) AS c${i}`);
    const rows = await db.query<Record<string, unknown>>(`SELECT ${probes.join(", ")}`, params.values);
    return conds.map((_cond, i) => rows[0]?.[`c${i}`] === true);
}

/** Runs one search. The parser and the SQL are the only places that know the syntax; this function owns the I/O. */
export async function runSearch(db: Db, req: SearchRequest): Promise<SearchOutcome> {
    const parsed = parseQuery(req.query);
    const f = parsed.filters;
    const hasFilters =
        f.spaces.length > 0 || f.tags.length > 0 || f.authors.length > 0 || f.inTitle || f.stale || f.draft ||
        f.updatedAfter !== null || f.updatedBefore !== null;
    if (parsed.clauses.length === 0 && !hasFilters) return emptyOutcome();

    const dict = await loadDictionary(db, parsed.clauses);
    const pages = dict.pages;
    const col = f.inTitle ? "title_tsv" : "search_tsv";
    const clauseOf = (c: QueryClause): CondFn => (params) => clauseCond(c, col, f.inTitle, params);
    const readable = new Readable(req);

    // The readable ids of every space where a clause matches. Each later check looks only inside these spaces, or in
    // the spaces of its own typo candidates, which are collected before the check.
    // На невеликій вікі дешевше отримати простори напряму. Фільтри й права
    // залишаються в запитах перевірки збігів та остаточного ранжування.
    let allSpacesChecked = false;
    if (!req.admin && req.spaceId) {
        await readable.collect([req.spaceId]);
        allSpacesChecked = true;
    } else if (!req.admin && req.readableIdsMany && pages > 0 && pages <= 5000) {
        const spaces = await db.query<{id:string}>("SELECT id FROM spaces WHERE archived_at IS NULL LIMIT 33");
        if (spaces.length <= 32) {
            await readable.collect(spaces.map(s => s.id));
            allSpacesChecked = true;
        } else await collectReadable(db, req, parsed, readable, parsed.clauses.map(clauseOf));
    } else await collectReadable(db, req, parsed, readable, parsed.clauses.map(clauseOf));

    // A word clause is absent when the dictionary has none of its stems, and (non-admins) also when the actor can read
    // no page that matches it: its pages are hidden, so the actor must see it as an unknown word.
    const absent = new Set<number>();
    parsed.clauses.forEach((c, index) => {
        if (c.kind === "word" && c.lexemes.every((l) => absentIn(dict, l))) absent.add(index);
    });
    if (!req.admin) {
        const probed = parsed.clauses.flatMap((c, index) =>
            !absent.has(index) && c.kind === "word" && c.lexemes.some(isTypedWord) ? [index] : [],
        );
        const present = await readableMatches(db, req, parsed, readable, probed.map((index) => clauseOf(parsed.clauses[index])));
        probed.forEach((index, n) => {
            if (!present[n]) absent.add(index);
        });
    }

    // Typo candidates of the absent clauses. Only candidates with a page the actor can read are applied, so a
    // suggestion and the hits it adds never name a word from a page the actor cannot read.
    const lookup = [
        ...new Set(parsed.clauses.flatMap((c, index) => (absent.has(index) ? c.lexemes.filter(isTypedWord).map((l) => l.word) : []))),
    ];
    await loadNearWords(db, lookup, dict);
    const cands = typoCandidates(parsed, absent, dict);
    let corrections: Correction[] = [];
    if (cands.length > 0) {
        const conds = cands.map((k) => (params: Params) => lexemeCond(k.lexeme, col, f.inTitle, params));
        // Права всіх просторів у межах запиту вже відомі. Кожну підказку
        // однаково перевіряємо за списком доступних сторінок.
        if (!allSpacesChecked) await collectReadable(db, req, parsed, readable, conds);
        corrections = applyCorrections(parsed, cands, await readableMatches(db, req, parsed, readable, conds));
    }
    if (!req.admin && readable.ids.length === 0) return emptyOutcome();

    // The matching pages: base conditions, the clause alternatives (corrected ones included), and the readable ids.
    const params = new Params();
    const where = baseConditions(params, req, parsed);
    const clauseTsqs = parsed.clauses.map(c => clauseTsquery(c.lexemes));
    const rankTsq = clauseTsqs.filter(Boolean).map(t => `(${t})`).join(req.mode === "any" ? " | " : " & ");
    const rankQuery = rankTsq && tsqueryOf(params, rankTsq);
    // Для звичайних слів синтаксис tsquery вже об’єднує всі альтернативи.
    // Фрази та ідентифікатори потребують додаткової дослівної перевірки.
    if (rankQuery && clauseTsqs.every(Boolean) && parsed.clauses.every(c => c.lexemes.every(l => l.origin !== "atom" && l.origin !== "phrase"))) {
        where.push(`p.${col} @@ ${rankQuery}`);
    } else {
        const conds = parsed.clauses.map(c => clauseCond(c, col, f.inTitle, params));
        if (conds.length) where.push(`(${conds.join(req.mode === "any" ? " OR " : " AND ")})`);
    }
    if (!req.admin) where.push(`p.id = ANY(${params.add(readable.parameter(db))}::text[])`);
    const bodyRank = !rankQuery ? "0::float8" : `ts_rank(p.${col}, ${rankQuery})`;
    const sqlRank =
        `SELECT p.id, ${bodyRank} AS body_rank, p.updated_at, count(*) OVER () AS total ${BASE_FROM}` +
        ` WHERE ${where.join(" AND ")} ORDER BY body_rank DESC, p.updated_at DESC, p.id LIMIT ${CANDIDATE_CAP}`;
    const ranks = await db.query<RankRow>(sqlRank, params.values);
    if (ranks.length === 0) return emptyOutcome();

    // Phase 2 reads the wide columns and the per-clause booleans of the top candidates only, with its own placeholders.
    const p2 = new Params();
    const idsParam = p2.add(ranks.map((r) => r.id));
    // Для пошуку лише в назві та слів без альтернатив повторно використовуємо
    // вже обчислений збіг. Окрема перевірка оригіналу потрібна для штрафу за розкладку.
    const hasAlternative = parsed.clauses.map(c => c.lexemes.some(l => !PRIMARY_ORIGINS.has(l.origin)));
    const clauseCols: string[] = [];
    parsed.clauses.forEach((c, i) => {
        clauseCols.push(`(${clauseCond(c, col, f.inTitle, p2)}) AS f${i}`);
        if (!f.inTitle) clauseCols.push(`(${clauseCond(c, "title_tsv", true, p2)}) AS t${i}`);
        if (hasAlternative[i]) {
            const originals = c.lexemes.filter(l => PRIMARY_ORIGINS.has(l.origin));
            const primary = orOf(originals.map(l => lexemeCond(l, col, f.inTitle, p2)));
            clauseCols.push(`(${primary}) AS p${i}`);
        }
    });
    const stamp = db.pooled && !db.inTx ? ", p.xmin::text || p.ctid::text AS row_stamp" : "";
    const sqlWide =
        "SELECT p.id, p.space_id, s.key AS space_key, p.title, p.icon, p.status, p.review_interval_days, p.verified_at, p.tags" + stamp +
        clauseCols.map((c) => `, ${c}`).join("") +
        ` ${BASE_FROM} WHERE p.id = ANY(${idsParam}::text[])`;
    const wide = await db.query<WideRow>(sqlWide, p2.values);
    const wideById = new Map(wide.map((w) => [w.id, w]));
    const rows: CandidateRow[] = [];
    for (const r of ranks) {
        const w = wideById.get(r.id);
        if (w) rows.push({ ...w, body_rank: r.body_rank, updated_at: r.updated_at, total: r.total });
    }
    if (rows.length === 0) return emptyOutcome();

    // Ranking features. Clause i is matched in the body when f{i}, in the title when t{i}, and through original forms
    // when p{i}; a clause corrected by a typo that matched is a typo match; other non-primary matches are layout ones.
    const total = Number(rows[0].total);
    const now = Date.now();
    const C = parsed.clauses.length;
    const correctedClause = new Set(corrections.map((c) => c.clauseIndex));
    const bestSim = new Map<number, number>();
    for (const c of corrections) bestSim.set(c.clauseIndex, Math.max(bestSim.get(c.clauseIndex) ?? 0, c.sim));
    const rarityOf = (i: number): number => {
        if (pages <= 0) return 0;
        let best = 0;
        for (const l of parsed.clauses[i].lexemes) {
            const d = l.terms.length === 1 && !isAtom(l.terms[0]) && dict.df.has(dfKey(l.terms[0], l.prefix))
                ? (dict.df.get(dfKey(l.terms[0], l.prefix)) ?? 0)
                : (dict.freq.get(l.word) ?? 0);
            best = Math.max(best, d);
        }
        return Math.log((pages + 1) / (best + 1)) / Math.log(pages + 1);
    };
    const freeText = normalize(parsed.freeText);

    const correctedIndices = [...correctedClause];
    const rarityByClause = parsed.clauses.map((_, i) => rarityOf(i));
    const ranked = rows.map((r) => {
        let nTitle = 0;
        let nBody = 0;
        let bodyOnly = 0;
        let tagHits = 0;
        let typoPenalty = 0;
        let layoutPenalty = 0;
        let rarity = 0;
        const tags = tagStems(r.tags);
        for (let i = 0; i < C; i++) {
            const inBody = r[`f${i}`] === true;
            const inTitle = f.inTitle ? inBody : r[`t${i}`] === true;
            if (inTitle) nTitle++;
            if (!inBody) continue;
            nBody++;
            if (!inTitle) bodyOnly++;
            rarity += rarityByClause[i];
            if (parsed.clauses[i].lexemes.some((l) => l.terms.length === 1 && tags.has(l.terms[0]))) tagHits++;
            if (correctedClause.has(i)) typoPenalty++;
            else if (hasAlternative[i] && r[`p${i}`] !== true) layoutPenalty++;
        }
        const typoSim = correctedIndices.length === 0 ? 0 : Math.max(0, ...correctedIndices.filter((i) => r[`f${i}`] === true).map((i) => bestSim.get(i) ?? 0));
        const titleNorm = normalize(r.title);
        const features: RankFeatures = {
            titleCoverage: C === 0 ? 0 : nTitle / C,
            headingCoverage: 0,
            bodyCoverage: C === 0 ? 1 : nBody / C,
            tagCoverage: C === 0 ? 0 : tagHits / C,
            coverage: C === 0 ? 1 : nBody / C,
            titleExact: freeText !== "" && titleNorm === freeText,
            titlePrefix: freeText !== "" && titleNorm.startsWith(freeText),
            phraseMatch: parsed.phrases.length > 0,
            typoSimilarity: typoSim,
            rarity: nBody === 0 ? 0 : rarity / nBody,
            bodyHits: 0,
            ageDays: Math.max(0, (now - toMs(r.updated_at)) / DAY_MS),
            stale: isStale(r, now),
            bodyRank: normalizeRank(Number(r.body_rank)),
            typoPenalty: C === 0 ? 0 : typoPenalty / C,
            layoutPenalty: C === 0 ? 0 : layoutPenalty / C,
        };
        const matchedIn: SearchRow["matchedIn"] = f.inTitle
            ? "title"
            : nTitle > 0
              ? bodyOnly > 0
                  ? "both"
                  : "title"
              : "body";
        return { row: r, score: rankScore(features), matchedIn };
    });
    ranked.sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
    const top = ranked.slice(0, req.limit);

    const highlightTerms = [...parsed.highlightTerms, ...corrections.map((c) => c.to)];
    const termsKey = JSON.stringify(highlightTerms);
    const cacheable = !!stamp && termsKey.length <= 256;
    const cache = excerpts.get(db) ?? new Map<string, Excerpt>();
    if (cacheable) excerpts.set(db, cache);
    const found = new Map<string, Excerpt>();
    const missing = new Map<string, CandidateRow>();
    const key = (row: CandidateRow) => JSON.stringify([row.id, row.row_stamp, termsKey]);
    for (const {row} of top) {
        const hit = cacheable && row.row_stamp && cache.get(key(row));
        if (hit) found.set(row.id, copyExcerpt(hit));
        else missing.set(row.id, row);
    }
    if (missing.size) {
        const bodies = await db.query<{id: string; content_md: string; row_stamp?: string}>(
            `SELECT p.id, p.content_md${stamp} FROM pages p WHERE p.id = ANY($1::text[])`, [[...missing.keys()]]);
        for (const b of bodies) {
            const row = missing.get(b.id);
            if (!row || row.row_stamp !== b.row_stamp) continue;
            const excerpt = bestSnippet(b.content_md, highlightTerms, SNIPPET_CHARS);
            found.set(b.id, excerpt);
            if (cacheable && row.row_stamp && row.id.length <= 128 && excerpt.highlights.length <= 32) {
                if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
                // Зріз JS-рядка може утримувати весь текст сторінки.
                const stored = copyExcerpt(excerpt);
                stored.text = stored.text.split("").join("");
                cache.set(key(row), stored);
            }
        }
    }
    const hits: SearchRow[] = top.map(({ row, score, matchedIn }) => {
        const snippet = found.get(row.id) ?? { text: "", highlights: [] };
        return {
            pageId: row.id,
            spaceId: row.space_id,
            spaceKey: row.space_key,
            title: row.title,
            icon: row.icon,
            snippet: snippet.text,
            score,
            highlights: snippet.highlights,
            matchedIn,
            updatedAt: new Date(toMs(row.updated_at)).toISOString(),
        };
    });
    // A correction is suggested only when the corrected query has readable hits: the total counts readable pages only.
    const suggestion = corrections.length > 0 && total > 0 ? suggestionText(parsed.raw, corrections) : null;
    return { hits, suggestion, total };
}

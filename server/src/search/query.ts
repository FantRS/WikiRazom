/**
 * Query parser for the wiki search box. Turns raw user text into AND-clauses of OR-alternatives (typed form,
 * keyboard-layout repair, transliteration), exclusions, exact phrases, atoms, filters, and a to_tsquery string
 * over stems. Never throws: any input yields a structured result (possibly empty) plus warnings.
 *
 * Syntax: words, "exact phrases", -exclusions, OR (or Ukrainian "або") between two words, a prefix match on the
 * last word (as-you-type), and filters space:KEY, tag:x, author:name, in:title, updated:>YYYY-MM-DD or
 * updated:<YYYY-MM-DD, is:stale, is:draft. A word that is not a known filter stays a word ("http://..." included).
 */
import { isAtom, layoutFix, normalize, stem, tokenize, translit } from "./text.js";

/** Longest raw query considered; the rest is dropped with a warning. Keeps every query cost bounded. */
export const MAX_QUERY_CHARS = 500;
const MAX_CLAUSES = 12;
const MAX_EXCLUDED = 8;
const MAX_ALTERNATIVES = 4;

export type LexemeOrigin = "original" | "layout" | "translit" | "phrase" | "atom" | "typo";

export interface QueryLexeme {
    /** Stems (or atoms) that must all occur: one term for a word, several for a phrase. */
    terms: string[];
    /** Prefix match (`:*` in to_tsquery). Set on the last clause and on terms shorter than 4 characters. */
    prefix: boolean;
    origin: LexemeOrigin;
    /** Normalized source word (or the whole atom or phrase) the lexeme was made from. Used for typo lookups. */
    word: string;
}

export interface QueryClause {
    kind: "word" | "phrase" | "atom";
    /** Normalized words of the clause (highlighting, typo suggestions). */
    words: string[];
    /** Alternatives that are ORed: the typed form first, then layout and transliteration variants. */
    lexemes: QueryLexeme[];
}

export interface QueryFilters {
    /** Space keys from space:KEY, lower case; a page matches when it is in any of them. */
    spaces: string[];
    /** Tags from tag:x, lower case; a page must carry all of them. */
    tags: string[];
    /** Names from author:name (owner or last editor), lower case; a page matches when any of them fits. */
    authors: string[];
    /** in:title: match the title stems only. */
    inTitle: boolean;
    /** updated:>DATE (or >=DATE): updated on or after that day, YYYY-MM-DD. */
    updatedAfter: string | null;
    /** updated:<DATE (or <=DATE): updated before that day (exclusive), YYYY-MM-DD. */
    updatedBefore: string | null;
    stale: boolean;
    draft: boolean;
}

export interface ParsedQuery {
    raw: string;
    /** AND of clauses. */
    clauses: QueryClause[];
    /** Negated lexemes (-word, -"phrase"). */
    excluded: QueryLexeme[];
    /**
     * Strings that should occur verbatim (case-insensitive): quoted phrases in normalized form and atoms such as
     * emails, ticket ids, URLs and versions. For ILIKE checks and the phrase bonus in ranking.
     */
    atoms: string[];
    /** Verbatim strings of negated phrases and atoms. */
    excludedAtoms: string[];
    /** Stems of each quoted phrase, in typed order (for the phrase bonus). */
    phrases: string[][];
    /** Normalized words of all positive clauses (for snippet highlighting). */
    highlightTerms: string[];
    /** Normalized words of the positive clauses, space-joined (for title comparisons). */
    freeText: string;
    filters: QueryFilters;
    /**
     * to_tsquery('simple', ...) text over stems, every lexeme quoted. Empty when there is no positive clause:
     * then the caller should rely on the filters and atoms alone.
     */
    tsquery: string;
    warnings: string[];
}

/** One whitespace-separated piece, or one quoted phrase (group 2; group 1 is "-" when negated). */
const PIECE_RE = /(-?)"([^"]*)(?:"|$)|(\S+)/g;
const FILTER_RE = /^(space|tag|author|in|updated|is):(.*)$/i;
const DATE_VALUE_RE = /^(>=?|<=?)?(\d{4}-\d{2}-\d{2})$/;
/** Characters a lexeme may keep inside a quoted to_tsquery literal. Quotes and backslashes never survive. */
const UNSAFE_LEXEME_CHARS_RE = /[^\p{L}\p{N}\p{M}._@:/+#-]/gu;

function isRealDate(s: string): boolean {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function emptyFilters(): QueryFilters {
    return { spaces: [], tags: [], authors: [], inTitle: false, updatedAfter: null, updatedBefore: null, stale: false, draft: false };
}

/** Lexemes for one token: the typed form, then layout-repaired and transliterated variants (deduplicated). */
function lexemesOf(token: string): QueryLexeme[] {
    if (isAtom(token)) return [{ terms: [token], prefix: false, origin: "atom", word: token }];
    const out: QueryLexeme[] = [];
    const add = (word: string, origin: LexemeOrigin): void => {
        const s = stem(word);
        if (!s || out.length >= MAX_ALTERNATIVES || out.some((l) => l.terms[0] === s)) return;
        out.push({ terms: [s], prefix: false, origin, word });
    };
    add(token, "original");
    const layout = layoutFix(token);
    if (layout !== token && layout !== "" && !isAtom(layout)) add(layout, "layout");
    if (/[Ѐ-ӿ]/.test(token)) {
        add(translit(token, "toLatin"), "translit");
    } else if (/^[a-z]+$/.test(token)) {
        add(translit(token, "toCyrillic"), "translit");
    }
    return out;
}

function sameLexeme(a: QueryLexeme, b: QueryLexeme): boolean {
    return a.terms.join("\u0001") === b.terms.join("\u0001");
}

/**
 * Parses a raw query. The result is safe to pass to to_tsquery: every lexeme is sanitized and quoted, parentheses
 * are balanced by construction, and no operator sits at an edge.
 */
export function parseQuery(input: string): ParsedQuery {
    const warnings: string[] = [];
    let raw = typeof input === "string" ? input : "";
    if (raw.length > MAX_QUERY_CHARS) {
        raw = raw.slice(0, MAX_QUERY_CHARS);
        warnings.push(`Запит обрізано до ${MAX_QUERY_CHARS} символів`);
    }

    const clauses: QueryClause[] = [];
    const excluded: QueryLexeme[] = [];
    const excludedAtoms: string[] = [];
    const atoms: string[] = [];
    const phrases: string[][] = [];
    const filters = emptyFilters();
    let pendingOr = false;

    const pushPositive = (kind: QueryClause["kind"], lexemes: QueryLexeme[], words: string[]): void => {
        if (pendingOr && clauses.length > 0) {
            const last = clauses[clauses.length - 1];
            for (const l of lexemes) if (!last.lexemes.some((x) => sameLexeme(x, l))) last.lexemes.push(l);
            last.words.push(...words);
            pendingOr = false;
            return;
        }
        pendingOr = false;
        if (clauses.length >= MAX_CLAUSES) {
            warnings.push(`Забагато умов: зайві ігноруються`);
            return;
        }
        clauses.push({ kind, words, lexemes });
    };

    const addToken = (token: string, neg: boolean): void => {
        if (neg) {
            if (excluded.length < MAX_EXCLUDED) {
                excluded.push(isAtom(token)
                    ? { terms: [token], prefix: false, origin: "atom", word: token }
                    : { terms: [stem(token)], prefix: false, origin: "original", word: token });
            }
            if (isAtom(token)) excludedAtoms.push(token);
            return;
        }
        if (isAtom(token)) atoms.push(token);
        pushPositive(isAtom(token) ? "atom" : "word", lexemesOf(token), [token]);
    };

    const applyFilter = (key: string, value: string): void => {
        const v = value.trim();
        if (v === "") {
            warnings.push(`Порожнє значення фільтра «${key}»`);
            return;
        }
        switch (key) {
            case "space":
                filters.spaces.push(normalize(v));
                return;
            case "tag":
                filters.tags.push(normalize(v));
                return;
            case "author":
                filters.authors.push(normalize(v));
                return;
            case "in":
                if (normalize(v) === "title") filters.inTitle = true;
                else warnings.push(`Фільтр in: підтримує лише «title»`);
                return;
            case "updated": {
                const m = DATE_VALUE_RE.exec(v);
                if (!m || !isRealDate(m[2])) {
                    warnings.push(`updated: очікується YYYY-MM-DD з > або <`);
                    return;
                }
                if (m[1]?.startsWith("<")) filters.updatedBefore = m[2];
                else filters.updatedAfter = m[2];
                return;
            }
            case "is": {
                const flag = normalize(v);
                if (flag === "stale") filters.stale = true;
                else if (flag === "draft") filters.draft = true;
                else warnings.push(`Фільтр is: підтримує stale або draft`);
                return;
            }
            default:
                return;
        }
    };

    const addPiece = (piece: string): void => {
        let neg = false;
        let body = piece;
        if (body.startsWith("-")) {
            neg = true;
            body = body.slice(1);
        }
        if (body === "") return;
        if (!neg && (body === "OR" || body === "або")) {
            pendingOr = clauses.length > 0;
            return;
        }
        const f = FILTER_RE.exec(body);
        if (f) {
            if (neg) warnings.push(`Заперечені фільтри ігноруються: ${f[1]}`);
            else applyFilter(f[1].toLowerCase(), f[2]);
            return;
        }
        for (const token of tokenize(body)) addToken(token, neg);
    };

    const addPhrase = (inner: string, neg: boolean): void => {
        const words = tokenize(inner);
        if (words.length === 0) return;
        if (words.length === 1) {
            addToken(words[0], neg);
            return;
        }
        const exact = normalize(inner);
        const terms = words.map((w) => (isAtom(w) ? w : stem(w)));
        const lexeme: QueryLexeme = { terms: [...new Set(terms)], prefix: false, origin: "phrase", word: exact };
        if (neg) {
            if (excluded.length < MAX_EXCLUDED) excluded.push(lexeme);
            excludedAtoms.push(exact);
            return;
        }
        atoms.push(exact);
        phrases.push(terms);
        pushPositive("phrase", [lexeme], words);
    };

    for (const m of raw.matchAll(PIECE_RE)) {
        if (m[3] !== undefined) addPiece(m[3]);
        else addPhrase(m[2] ?? "", m[1] === "-");
    }

    // Prefix matching: the last clause (as-you-type) and every short term.
    const last = clauses[clauses.length - 1];
    for (const clause of clauses) {
        for (const lex of clause.lexemes) {
            const single = lex.terms.length === 1 ? lex.terms[0] : undefined;
            lex.prefix = single !== undefined && !isAtom(single) && (clause === last || single.length < 4);
        }
    }

    const positive = clauses.map((clause) => clauseTsquery(clause.lexemes)).filter((t) => t !== "");
    const negative = excluded.map(lexemeTsquery).filter((t) => t !== "").map((t) => `!${t}`);
    const tsquery = positive.length === 0 ? "" : [...positive, ...negative].join(" & ");

    return {
        raw,
        clauses,
        excluded,
        atoms,
        excludedAtoms,
        phrases,
        highlightTerms: [...new Set(clauses.flatMap((c) => c.words))],
        freeText: [...new Set(clauses.flatMap((c) => c.words))].join(" "),
        filters,
        tsquery,
        warnings,
    };
}

/** Quoted to_tsquery literal for one stem; empty when nothing safe remains. */
function quoteLexeme(term: string, prefix: boolean): string {
    const s = term.replace(UNSAFE_LEXEME_CHARS_RE, "");
    if (s === "") return "";
    return `'${s}'${prefix ? ":*" : ""}`;
}

/** A lexeme: one quoted stem, or a phrase as a conjunction of quoted stems. */
export function lexemeTsquery(lex: QueryLexeme): string {
    const parts = lex.terms
        .map((t) => quoteLexeme(t, lex.prefix && lex.terms.length === 1))
        .filter((p) => p !== "");
    if (parts.length === 0) return "";
    return parts.length === 1 ? parts[0] : `(${parts.join(" & ")})`;
}

/** OR of the alternatives of one clause, as a to_tsquery fragment. Empty when no alternative is usable. */
export function clauseTsquery(lexemes: QueryLexeme[]): string {
    const alts = lexemes.map(lexemeTsquery).filter((t) => t !== "");
    if (alts.length === 0) return "";
    return alts.length === 1 ? alts[0] : `(${alts.join(" | ")})`;
}

/** Stem-level exclusions (single words only; atoms and phrases are checked verbatim) as an OR fragment. */
export function excludedTsquery(excluded: QueryLexeme[]): string {
    const alts = excluded
        .filter((l) => l.origin === "original" && l.terms.length === 1)
        .map(lexemeTsquery)
        .filter((t) => t !== "");
    return alts.join(" | ");
}

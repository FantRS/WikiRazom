/**
 * Search snippets: the window of a page's plain text that contains the most distinct query terms, with the matched
 * spans marked. Matching is stem-aware, so "доступу" highlights for the query "доступи".
 */
import { isAtom, markdownToPlain, normalize, scanTokens, stem, tokenize } from "./text.js";

const DEFAULT_MAX_LEN = 240;
/** Characters of context kept before the first match of a window. */
const CONTEXT_BEFORE = 60;
/** How far a window edge may move to land on a space instead of inside a word. */
const WORD_EDGE_SCAN = 15;
const ELLIPSIS = "…";
/** Stems shorter than this match only exactly; longer ones also match as a prefix ("налаштуйте" vs "налаштув"). */
const PREFIX_MATCH_MIN = 5;

export interface Snippet {
    text: string;
    /** Half-open [start, end) ranges into `text`, sorted, non-overlapping. */
    highlights: [number, number][];
}

interface TermKey {
    /** Stem for words, the normalized string for atoms. */
    value: string;
    atom: boolean;
}

interface Match {
    start: number;
    end: number;
    /** Index into the term keys. */
    term: number;
}

function sameFamily(token: TermKey, text: string, atom: boolean): boolean {
    if (atom !== token.atom) return false;
    if (text === token.value) return true;
    if (atom) return false;
    return Math.min(text.length, token.value.length) >= PREFIX_MATCH_MIN &&
        (text.startsWith(token.value) || token.value.startsWith(text));
}

function termKeysOf(highlightTerms: readonly string[]): TermKey[] {
    const seen = new Set<string>();
    const keys: TermKey[] = [];
    for (const term of highlightTerms) {
        if (typeof term !== "string") continue;
        for (const word of tokenize(term)) {
            const atom = isAtom(word);
            const value = atom ? word : stem(word);
            const id = `${atom ? "a" : "s"}:${value}`;
            if (seen.has(id)) continue;
            seen.add(id);
            keys.push({ value, atom });
        }
    }
    return keys;
}

// Індекс лише за точним текстом уже дозволеної сторінки. Без ідентифікаторів і прав.
type Span = {start:number; end:number; text:string; atom:boolean};
const prepared = new Map<string,{plain:string; spans:Span[]; cost:number}>();
let used = 0;
// Короткі слова повторюються між документами. Позиції завжди беремо з поточного тексту.
const words = new Map<string, TermKey>();
function wordKey(raw: string): TermKey {
    const cached = words.get(raw);
    if (cached) return cached;
    const short = raw.length <= 48;
    const token = short && raw.length >= 13 ? raw.split("").join("") : raw;
    const word = normalize(token);
    const atom = isAtom(word);
    const key = { atom, value: atom ? word : stem(word) };
    if (short) {
        if (words.size >= 16384) words.clear();
        // Копія не утримує весь вихідний документ через зріз рядка.
        words.set(token, key);
    }
    return key;
}
function prepare(markdown:string) {
    const hit = prepared.get(markdown);
    if (hit) {
        prepared.delete(markdown);
        prepared.set(markdown, hit);
        return hit;
    }
    const plain = markdownToPlain(markdown);
    const spans = scanTokens(plain).map(({text:raw,start,end}) => {
        const { atom, value } = wordKey(raw);
        return { start, end, atom, text: value };
    });
    const cost = 256 + 4*(markdown.length + plain.length) + spans.length*128;
    const result = {plain,spans,cost};
    if (cost <= 256*1024) {
        while (used + cost > 32*1024*1024) {
            const first = prepared.keys().next().value!;
            used -= prepared.get(first)!.cost;
            prepared.delete(first);
        }
        prepared.set(markdown,result);
        used += cost;
    }
    return result;
}

function matchTerm({text,atom}: Span, keys: TermKey[]): number {
    for (let k = 0; k < keys.length; k++) {
        if (sameFamily(keys[k], text, atom)) return k;
    }
    return -1;
}

/** A surrogate pair must never be cut: a window edge on a low surrogate moves past it. */
function startCut(s: string, i: number): number {
    return i > 0 && i < s.length && isLowSurrogate(s.charCodeAt(i)) ? i + 1 : i;
}

function endCut(s: string, i: number): number {
    return i > 0 && i < s.length && isLowSurrogate(s.charCodeAt(i)) ? i - 1 : i;
}

function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
    const sorted = ranges.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out: [number, number][] = [];
    for (const [s, e] of sorted) {
        const top = out[out.length - 1];
        if (top && s <= top[1]) top[1] = Math.max(top[1], e);
        else out.push([s, e]);
    }
    return out;
}

/** Leading window without matches: plain text from the beginning. */
function beginningWindow(plain: string, limit: number): Snippet {
    let end = Math.min(plain.length, limit);
    end = endCut(plain, end);
    const body = plain.slice(0, end).trimEnd();
    return { text: body + (end < plain.length ? ELLIPSIS : ""), highlights: [] };
}

/**
 * Best snippet of a Markdown page for the given highlight terms (raw words or phrases from the query).
 * The window is at most `maxLen` characters of text, plus one ellipsis at each cut. Highlights index into `text`.
 * With no matching term the snippet is the beginning of the page.
 */
export function bestSnippet(markdown: string, highlightTerms: readonly string[], maxLen = DEFAULT_MAX_LEN): Snippet {
    const limit = Math.max(20, Math.floor(Number.isFinite(maxLen) ? maxLen : DEFAULT_MAX_LEN));
    const {plain,spans} = prepare(typeof markdown === "string" ? markdown : "");
    const keys = termKeysOf(Array.isArray(highlightTerms) ? highlightTerms : []);

    const matches: Match[] = [];
    if (keys.length > 0) {
        for (const span of spans) {
            const term = matchTerm(span, keys);
            if (term >= 0) matches.push({ start: span.start, end: span.end, term });
        }
    }
    if (matches.length === 0) return beginningWindow(plain, limit);

    // Sliding window over the matches: each match is an anchor. A match counts only when it lies fully inside the
    // window. Both window edges only move forward, so one pass with two pointers is enough.
    const counts = new Map<number, number>();
    let distinct = 0;
    const add = (term: number): void => {
        const c = counts.get(term) ?? 0;
        if (c === 0) distinct++;
        counts.set(term, c + 1);
    };
    const remove = (term: number): void => {
        const c = counts.get(term) ?? 0;
        if (c <= 1) {
            counts.delete(term);
            distinct--;
        } else counts.set(term, c - 1);
    };
    let best = { ws: 0, we: 0, distinct: -1, total: -1, first: 0, last: 0 };
    let j = 0;
    let r = 0;
    for (let i = 0; i < matches.length; i++) {
        const ws = Math.max(0, matches[i].start - CONTEXT_BEFORE);
        const we = Math.min(plain.length, ws + limit);
        while (r < matches.length && matches[r].end <= we) {
            add(matches[r].term);
            r++;
        }
        while (j < r && matches[j].start < ws) {
            remove(matches[j].term);
            j++;
        }
        const total = r - j;
        if (distinct > best.distinct || (distinct === best.distinct && total > best.total)) {
            best = {
                ws,
                we,
                distinct,
                total,
                first: total > 0 ? matches[j].start : ws,
                last: total > 0 ? matches[r - 1].end : we,
            };
        }
    }

    // Snap the edges to spaces when that is close, but never across a counted match; then keep whole code points.
    let ws = best.ws;
    let we = best.we;
    if (ws > 0) {
        const sp = plain.indexOf(" ", ws);
        if (sp !== -1 && sp - ws <= WORD_EDGE_SCAN && sp + 1 <= best.first) ws = sp + 1;
    }
    if (we < plain.length) {
        const sp = plain.lastIndexOf(" ", we);
        if (sp !== -1 && we - sp <= WORD_EDGE_SCAN && sp >= best.last && sp > ws) we = sp;
    }
    ws = startCut(plain, ws);
    we = endCut(plain, we);
    while (ws < we && plain[ws] === " ") ws++;
    while (we > ws && plain[we - 1] === " ") we--;
    if (we <= ws) return beginningWindow(plain, limit);

    const prefix = ws > 0 ? ELLIPSIS : "";
    const suffix = we < plain.length ? ELLIPSIS : "";
    const offset = prefix.length - ws;
    const highlights = mergeRanges(
        matches
            .filter((m) => m.end > ws && m.start < we)
            .map((m): [number, number] => [Math.max(m.start, ws) + offset, Math.min(m.end, we) + offset]),
    );
    return { text: prefix + plain.slice(ws, we) + suffix, highlights };
}

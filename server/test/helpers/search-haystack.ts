/**
 * Shared search corpora. search-core.test.ts checks what the ranker and tokenizer return on this data;
 * perf-search-core.test.ts times the same calls. Both build the corpus here, so they measure identical input.
 */
import { damerauLevenshtein, normalize, parseQuery, rankScore, type RankFeatures, searchDocument, stem, suggestCorrections, tokenize } from "../../src/search/index.js";

/** Deterministic PRNG (mulberry32): the benchmark corpus is identical on every run. */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** About 1 MB of Ukrainian text: a 4000-word vocabulary with skewed word choice, and punctuation. Identical on every run. */
export function megabyteUkrainianText(): string {
    const rng = mulberry32(42);
    const vocab = Array.from({ length: 4000 }, () => randomWord(rng));
    const parts: string[] = [];
    let size = 0;
    while (size < 1_000_000) {
        const w = rng() < 0.2 ? FILLER[Math.floor(rng() * FILLER.length)] : vocab[Math.floor(vocab.length * rng() ** 2)];
        const piece = rng() < 0.08 ? `${w}, ` : rng() < 0.05 ? `${w}. ` : `${w} `;
        parts.push(piece);
        size += piece.length;
    }
    return parts.join("");
}

const CONSONANTS = "бвгджзклмнпрстфхцчшщ";
const VOWELS = "аеиіоуяю";
const FILLER = ["і", "в", "на", "що", "з", "та", "для", "це", "до", "як"];
const TAGS = ["інфра", "hr", "продукт", "фінанси", "безпека", "onboarding"];

function randomWord(rng: () => number): string {
    const syllables = 2 + Math.floor(rng() * 3);
    let w = "";
    for (let i = 0; i < syllables; i++) {
        w += CONSONANTS[Math.floor(rng() * CONSONANTS.length)] + VOWELS[Math.floor(rng() * VOWELS.length)];
    }
    if (rng() < 0.5) w += CONSONANTS[Math.floor(rng() * CONSONANTS.length)];
    return w;
}


interface Needle {
    title: string;
    body: string;
}

/** Rare facts. Each needle has words that no generated page can contain (random syllables never form them). */
const NEEDLES: Needle[] = [
    { title: "Протокол Зефір", body: "Для входу до сховища Бурштин використовуйте протокол Зефір з двофакторною автентифікацією. Ключ видає адміністратор через вкладку безпеки." },
    { title: "Кластер Цитрус", body: "Розгортання кластера Цитрус-7 виконано у вівторок. Тікет CTR-9921 закрито." },
    { title: "Пароль для Каштан", body: "Внутрішній сервер Каштан приймає лише ключі ed25519. Контакт: ivan.kashtan@example.org." },
    { title: "Ферма Гудзик", body: "Ферма Гудзик розташована в Чернігові; заявки веде Оксана. Гудзик потребує двох ядер." },
    { title: "Вебхук Нептун", body: "Нептун надсилає події через вебхуки, підпис HMAC-SHA256." },
    { title: "Журнал Ринок", body: "Журнал Ринок зберігає події. Запис №77 опрацьовано." },
    { title: "Сириця", body: "Сириця — схема маршрутизації для Лісового кластера, версія 3.14.2." },
    { title: "Міграції Аргус", body: "Скрипт міграції Аргус знімає блокування таблиць при переході на схему v2." },
    { title: "Тікет Сапфір", body: "Сапфірові плагінам потрібна ліцензія Ліра-Про." },
    { title: "Баланс Ірбіс", body: "Щомісячний баланс Ірбіс зводиться до 14 червня." },
    { title: "Чарунка Квант", body: "Чарунка Квант потребує оновлення прошивки на стенді Омега-3." },
    { title: "Сховище Бурштин", body: "Резервні копії сховища Бурштин шифруються ключем BRS-AES-2048." },
    { title: "Адресна книга Кіт", body: "Контакт відділу: kit-support@example.org, відповідь протягом дня." },
    { title: "Мітинг Офіра", body: "Офіра переносимо на четвер; запрошення розсилає Тарас Гвоздь." },
    { title: "Квітка Ерис", body: "Ерис — інструмент перекладу текстів; вимагає ліцензію Клаптик." },
];

/** 15 queries, each phrased differently from its needle. `top` is the rank the needle must reach. */
export const NEEDLE_QUERIES: { q: string; kind: string; needle: number; top: number }[] = [
    { q: "автентифікації зефіру", kind: "inflected", needle: 0, top: 1 },
    { q: "CTR-9921", kind: "ticket id", needle: 1, top: 1 },
    { q: "ivan.kashtan@example.org", kind: "email", needle: 2, top: 1 },
    { q: "гудзк ферми", kind: "typo", needle: 3, top: 3 },
    { q: "neptun", kind: "translit", needle: 4, top: 1 },
    { q: "hbyjr", kind: "wrong layout", needle: 5, top: 3 },
    { q: "маршрутизації 3.14.2", kind: "partial phrase", needle: 6, top: 1 },
    { q: "міграції аргуса блокування", kind: "inflected + partial", needle: 7, top: 1 },
    { q: "сапфіру плагінів", kind: "inflected", needle: 8, top: 1 },
    { q: "ірбыс 14 червня", kind: "typo", needle: 9, top: 3 },
    { q: "омега-3", kind: "ticket id", needle: 10, top: 1 },
    { q: "brs-aes-2048", kind: "ticket id", needle: 11, top: 1 },
    { q: "kit-support@example.org", kind: "email", needle: 12, top: 1 },
    { q: "ofira", kind: "translit", needle: 13, top: 1 },
    { q: "перекладі текстів", kind: "inflected + partial", needle: 14, top: 1 },
];

interface IndexedDoc {
    id: string;
    title: string;
    norm: string;
    titleStems: Set<string>;
    headStems: Set<string>;
    tagStems: Set<string>;
    stems: Set<string>;
    terms: string[];
    tf: Map<string, number>;
    ageDays: number;
}

/** In-memory index built only from the functions under test: searchDocument stems, parseQuery, rankScore. */
export function buildIndex(): { docs: IndexedDoc[]; postings: Map<string, number[]>; vocabWords: string[]; wordFreq: Map<string, number> } {
    const rng = mulberry32(20260516);
    const vocab: string[] = [];
    const seen = new Set<string>();
    while (vocab.length < 4000) {
        const w = randomWord(rng);
        if (!seen.has(w)) {
            seen.add(w);
            vocab.push(w);
        }
    }
    const docs: IndexedDoc[] = [];
    const pageText = (): string => {
        const sentences: string[] = [];
        let words = 0;
        const target = 60 + Math.floor(rng() * 60);
        while (words < target) {
            const len = 8 + Math.floor(rng() * 5);
            const sent: string[] = [];
            for (let i = 0; i < len; i++) {
                sent.push(rng() < 0.2 ? FILLER[Math.floor(rng() * FILLER.length)] : vocab[Math.floor(vocab.length * rng() ** 2)]);
            }
            sentences.push(`${sent.join(" ")}.`);
            words += len;
        }
        return sentences.join(" ");
    };
    const addDoc = (id: string, title: string, body: string, tags: string[], ageDays: number): void => {
        const tagText = tags.join(" ");
        const headingLines = body.split("\n").filter((l) => l.startsWith("## ")).join("\n");
        const index = searchDocument(title, body, tagText);
        const titleIndex = searchDocument(title, "");
        const tagIndex = searchDocument("", tagText);
        const headIndex = searchDocument("", headingLines);
        const tf = new Map<string, number>();
        for (const token of tokenize(body)) {
            const s = stem(token);
            tf.set(s, (tf.get(s) ?? 0) + 1);
        }
        docs.push({
            id,
            title,
            norm: normalize(`${title}\n${body}`),
            titleStems: new Set(titleIndex.stems.split(" ").filter(Boolean)),
            headStems: new Set(headIndex.stems.split(" ").filter(Boolean)),
            tagStems: new Set(tagIndex.stems.split(" ").filter(Boolean)),
            stems: new Set(index.stems.split(" ").filter(Boolean)),
            terms: index.terms,
            tf,
            ageDays,
        });
    };
    for (let p = 0; p < 3000; p++) {
        const titleWords = Array.from({ length: 2 + Math.floor(rng() * 3) }, () => vocab[Math.floor(vocab.length * rng() ** 2)]);
        let body = pageText();
        if (rng() < 0.4) body = `## ${vocab[Math.floor(rng() * vocab.length)]} ${vocab[Math.floor(rng() * vocab.length)]}\n\n${body}`;
        const tags = rng() < 0.4 ? [TAGS[Math.floor(rng() * TAGS.length)]] : [];
        addDoc(`p-${p}`, titleWords.join(" "), body, tags, Math.floor(rng() * 900));
    }
    NEEDLES.forEach((n, i) => addDoc(`needle-${i}`, n.title, n.body, [], 3));

    const postings = new Map<string, number[]>();
    docs.forEach((d, idx) => {
        for (const s of d.stems) {
            const list = postings.get(s);
            if (list) list.push(idx);
            else postings.set(s, [idx]);
        }
    });
    // Typo dictionary: words with the number of pages containing them.
    const wordFreq = new Map<string, number>();
    for (const d of docs) for (const w of d.terms) wordFreq.set(w, (wordFreq.get(w) ?? 0) + 1);
    const vocabWords = [...wordFreq.keys()];
    return { docs, postings, vocabWords, wordFreq };
}

interface Ranked {
    id: string;
    score: number;
}

export function makeRanker(index: ReturnType<typeof buildIndex>): (raw: string) => Ranked[] {
    const { docs, postings, vocabWords, wordFreq } = index;
    const N = docs.length;
    const stemList = [...postings.keys()];

    /** Doc indices for one lexeme: exact or prefix postings, intersection for phrases. */
    const docsFor = (terms: string[], prefix: boolean): Set<number> => {
        if (terms.length > 1) {
            let acc = docsFor([terms[0]], false);
            for (const t of terms.slice(1)) {
                const s = docsFor([t], false);
                acc = new Set([...acc].filter((d) => s.has(d)));
            }
            return acc;
        }
        const out = new Set<number>();
        const term = terms[0];
        if (prefix) {
            for (const key of stemList) if (key.startsWith(term)) for (const d of postings.get(key) ?? []) out.add(d);
        } else {
            for (const d of postings.get(term) ?? []) out.add(d);
        }
        return out;
    };

    const lexemeHits = (terms: string[], prefix: boolean, field: Set<string>): boolean => {
        if (terms.length > 1) return terms.every((t) => field.has(t));
        const term = terms[0];
        if (!prefix) return field.has(term);
        for (const s of field) if (s.startsWith(term)) return true;
        return false;
    };

    return (raw: string): Ranked[] => {
        const pq = parseQuery(raw);
        const clauseDocs: Set<number>[] = [];
        const clauseTypo: number[] = [];
        const clauseRarity: number[] = [];
        for (const clause of pq.clauses) {
            const matched = new Set<number>();
            for (const lex of clause.lexemes) for (const d of docsFor(lex.terms, lex.prefix)) matched.add(d);
            let typo = 0;
            if (matched.size === 0 && clause.kind === "word") {
                // Typo expansion: the nearest dictionary words, expanded to stems.
                const best = suggestCorrections(clause.words[0], vocabWords, 3, wordFreq);
                for (const s of best) for (const d of docsFor([stem(s)], false)) matched.add(d);
                if (best.length > 0 && matched.size > 0) {
                    const dist = damerauLevenshtein(clause.words[0], best[0]);
                    typo = 1 - dist / Math.max(clause.words[0].length, best[0].length);
                }
            }
            // Rarity from the clause's document frequency: a term in few pages is a strong signal.
            clauseDocs.push(matched);
            clauseTypo.push(typo);
            clauseRarity.push(matched.size === 0 ? 0 : Math.log((N + 1) / (matched.size + 1)) / Math.log(N + 1));
        }

        const candidates = new Set<number>();
        for (const s of clauseDocs) for (const d of s) candidates.add(d);
        const C = Math.max(1, pq.clauses.length);
        const normQuery = normalize(raw);
        const out: Ranked[] = [];
        for (const d of candidates) {
            const doc = docs[d];
            let covered = 0;
            let inTitle = 0;
            let inHead = 0;
            let inTags = 0;
            let typoSim = 0;
            let rarity = 0;
            let bodyHits = 0;
            pq.clauses.forEach((clause, i) => {
                if (!clauseDocs[i].has(d)) return;
                covered++;
                rarity += clauseRarity[i];
                typoSim = Math.max(typoSim, clauseTypo[i]);
                const lexes = clause.lexemes;
                if (lexes.some((l) => lexemeHits(l.terms, l.prefix, doc.titleStems))) inTitle++;
                if (lexes.some((l) => lexemeHits(l.terms, l.prefix, doc.headStems))) inHead++;
                if (lexes.some((l) => lexemeHits(l.terms, l.prefix, doc.tagStems))) inTags++;
                for (const l of lexes) if (l.terms.length === 1) bodyHits += doc.tf.get(l.terms[0]) ?? 0;
            });
            const features: RankFeatures = {
                titleCoverage: inTitle / C,
                headingCoverage: inHead / C,
                bodyCoverage: covered / C,
                tagCoverage: inTags / C,
                coverage: covered / C,
                titleExact: normalize(doc.title) === normQuery,
                titlePrefix: normalize(doc.title).startsWith(normQuery),
                phraseMatch: pq.atoms.length > 0 && pq.atoms.every((a) => doc.norm.includes(a)),
                typoSimilarity: typoSim,
                rarity: rarity / C,
                bodyHits,
                ageDays: doc.ageDays,
                stale: false,
            };
            out.push({ id: doc.id, score: rankScore(features) });
        }
        out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
        return out;
    };
}

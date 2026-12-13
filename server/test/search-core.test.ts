import { describe, expect, it } from "vitest";
import {
    bestSnippet,
    damerauLevenshtein,
    isAtom,
    isTypoWord,
    layoutFix,
    markdownToPlain,
    normalize,
    parseQuery,
    rankScore,
    type RankFeatures,
    searchDocument,
    stem,
    stemEn,
    suggestCorrections,
    tokenize,
    translit,
} from "../src/search/index.js";
import { buildIndex, makeRanker, megabyteUkrainianText, mulberry32, NEEDLE_QUERIES } from "./helpers/search-haystack.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function familyStems(forms: string[]): Set<string> {
    return new Set(forms.map((w) => stem(normalize(w))));
}

/**
 * Structural check of a to_tsquery string produced by parseQuery: quoted lexemes only, balanced parentheses, no
 * empty groups, no operator at an edge or two operators in a row.
 */
function expectValidTsquery(q: string): void {
    if (q === "") return;
    const shape = q.replace(/'[^']*'/g, "L");
    expect(shape).not.toContain("'");
    expect(shape).toMatch(/^[L()&|!:*<\-> ]*$/);
    let depth = 0;
    for (const c of shape) {
        if (c === "(") depth++;
        if (c === ")") depth--;
        expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
    expect(shape).not.toMatch(/\(\s*\)/);
    expect(shape).not.toMatch(/[&|]\s*[&|)]/);
    expect(shape).not.toMatch(/\(\s*[&|]/);
    expect(shape.trim()).not.toMatch(/^[&|)]/);
    expect(shape.trim()).not.toMatch(/[&|(!]$/);
    expect(q).not.toContain("''");
}

// ---------------------------------------------------------------------------
// Stemming
// ---------------------------------------------------------------------------

const UK_FAMILIES: string[][] = [
    ["доступ", "доступу", "доступи", "доступом", "доступів", "доступами", "доступах", "доступі", "доступам"],
    ["звіт", "звіти", "звітів", "звітам", "звітом", "звітами", "звітах", "звітність"],
    ["тестування", "тестувати"],
    ["пункт", "пункту", "пункти", "пунктів"],
    ["проект", "проекту", "проекти", "проектів", "проектом", "проектами"],
    ["сторінка", "сторінки", "сторінку", "сторінці", "сторінкам", "сторінками"],
    ["користувач", "користувача", "користувачу", "користувачі", "користувачів", "користувачем", "користувачам", "користувачами"],
    ["документ", "документа", "документу", "документи", "документів", "документом", "документами"],
    ["сервер", "сервера", "сервером", "сервери", "серверів", "серверам"],
    ["пошук", "пошуку", "пошуки", "пошуків", "пошуком", "пошукам"],
    ["онбординг", "онбордингу", "онбордингом", "онбординги", "онбордингів"],
    ["пароль", "пароля", "паролю", "паролі", "паролів", "паролем"],
    ["файл", "файлу", "файли", "файлів", "файлом", "файлами"],
    ["таблиця", "таблиці", "таблицю", "таблицею", "таблиць", "таблицями"],
    ["запис", "запису", "записи", "записів", "записом", "записами"],
    ["коментар", "коментаря", "коментарю", "коментарі", "коментарів", "коментарем", "коментарями"],
    ["тег", "тега", "тегу", "теги", "тегів", "тегам", "тегами"],
    ["помилка", "помилки", "помилку", "помилці", "помилкам", "помилками"],
    ["мережа", "мережі", "мережу", "мережею", "мереж", "мережам"],
    ["адреса", "адреси", "адресу", "адресі", "адресою", "адрес"],
    ["вкладка", "вкладки", "вкладку", "вкладці", "вкладкам"],
    ["шаблон", "шаблону", "шаблони", "шаблонів", "шаблоном"],
    ["дата", "дати", "дату", "датою"],
    ["умова", "умови", "умову", "умовою", "умов"],
    ["сховище", "сховища", "сховищу", "сховищем"],
    ["вікно", "вікна", "вікном"],
    ["функція", "функції", "функцію", "функцією"],
    ["правило", "правила", "правилу", "правилом"],
    ["налаштування", "налаштувати"],
    ["ключ", "ключа", "ключу", "ключі", "ключів", "ключем", "ключами"],
    ["кнопка", "кнопки", "кнопку", "кнопці", "кнопкам"],
    ["лист", "листа", "листу", "листи", "листів", "листом", "листами"],
];

const EN_FAMILIES: string[][] = [
    ["page", "pages"],
    ["search", "searches", "searched", "searching"],
    ["user", "users"],
    ["link", "links", "linked", "linking"],
    ["document", "documents", "documented", "documenting"],
    ["configure", "configured", "configuring"],
    ["deploy", "deployed", "deploying", "deployment", "deployments", "deploys"],
    ["permission", "permissions"],
    ["edit", "edits", "edited", "editing"],
    ["create", "creates", "created", "creating"],
    ["view", "views", "viewed", "viewing"],
    ["update", "updates", "updated", "updating"],
    ["task", "tasks"],
    ["notification", "notifications"],
    ["wiki", "wikis"],
    ["admin", "admins"],
];

describe("stemming", () => {
    it.each(UK_FAMILIES.map((f) => [f[0], f] as const))("Ukrainian family %s shares one stem", (_, forms) => {
        expect(familyStems(forms).size).toBe(1);
    });

    it("Ukrainian families are at least 30", () => {
        expect(UK_FAMILIES.length).toBeGreaterThanOrEqual(30);
    });

    it.each(EN_FAMILIES.map((f) => [f[0], f] as const))("English family %s shares one stem", (_, forms) => {
        expect(new Set(forms.map(stemEn)).size).toBe(1);
    });

    it("English families are at least 10", () => {
        expect(EN_FAMILIES.length).toBeGreaterThanOrEqual(10);
    });

    it("налаштуйте and налаштування overlap by prefix (verb imperative vs noun)", () => {
        // The imperative keeps a -уйте stem; the query side covers it with prefix matching.
        expect(stem("налаштуйте").startsWith("налашту")).toBe(true);
        expect(stem("налаштування").startsWith("налашту")).toBe(true);
    });

    it("never strips below a 3-character stem and keeps short words", () => {
        expect(stem("тег")).toBe("тег");
        expect(stem("їх")).toBe("їх");
        expect(stem("ок")).toBe("ок");
    });

    it("hyphenated compounds stem each part", () => {
        expect(stem("e-mail")).toBe("e-mail");
        expect(stem("сервери-шаблони")).toBe("сервер-шаблон");
    });

    it("atoms are not stemmed", () => {
        expect(stem("ctr-9921")).toBe("ctr-9921");
        expect(stem("3.14.2")).toBe("3.14.2");
        expect(isAtom("ivan@example.org")).toBe(true);
        expect(isAtom("доступ")).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Normalization and tokenization
// ---------------------------------------------------------------------------

describe("normalize", () => {
    it("lower-cases, removes stress marks, unifies apostrophes and ё, collapses whitespace", () => {
        expect(normalize("Наго́лос")).toBe("наголос");
        expect(normalize("Ёлка")).toBe("елка");
        expect(normalize("п’ятниця пʼятниця п`ятниця")).toBe("п'ятниця п'ятниця п'ятниця");
        expect(normalize("  a \n\t b  ")).toBe("a b");
    });

    it("keeps й, ї and є as letters", () => {
        expect(normalize("Йо Їжак Єдність")).toBe("йо їжак єдність");
    });

    it("tolerates non-string input", () => {
        expect(normalize(undefined as unknown as string)).toBe("");
    });
});

describe("tokenize", () => {
    it("keeps Cyrillic words with internal apostrophes and hyphens", () => {
        expect(tokenize("П'ятниця, e-mail, кіт-друг")).toEqual(["п'ятниця", "e-mail", "кіт-друг"]);
    });

    it("keeps atoms whole: emails, URLs, ticket ids, versions, file names", () => {
        const tokens = tokenize("Пишіть ivan.kashtan@example.org, CTR-9921, версія 3.14.2, файл Report.PDF, https://x.ua/a.");
        expect(tokens).toContain("ivan.kashtan@example.org");
        expect(tokens).toContain("ctr-9921");
        expect(tokens).toContain("3.14.2");
        expect(tokens).toContain("report.pdf");
        expect(tokens).toContain("https://x.ua/a");
    });

    it("returns nothing for punctuation only", () => {
        expect(tokenize("!!! ... ((( ;;;")).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// Layout and transliteration
// ---------------------------------------------------------------------------

describe("layoutFix", () => {
    it.each([
        ["ljcnegb", "доступи"],
        ["ghbdsn", "привіт"],
        ["руддщ", "hello"],
        ["'lyscnm", "єдність"],
        ["\\fyjr", "ґанок"],
        ["];fr", "їжак"],
        ["hbyjr", "ринок"],
        ["cbhbwz", "сириця"],
    ])("converts %s to %s", (typed, intended) => {
        expect(layoutFix(typed)).toBe(intended);
    });

    it.each(["wikirazom", "page", "доступ", "wiki"])("leaves plausible %s unchanged", (word) => {
        expect(layoutFix(word)).toBe(word);
    });
});

describe("translit", () => {
    it("transliterates Ukrainian with the KMU 2010 scheme", () => {
        expect(translit("доступ")).toBe("dostup");
        expect(translit("центр")).toBe("tsentr");
        expect(translit("щастя")).toBe("shchastia");
        expect(translit("їжак")).toBe("yizhak");
    });

    it("reverses Latin to Ukrainian approximately", () => {
        expect(translit("dostup", "toCyrillic")).toBe("доступ");
        expect(translit("tsentr", "toCyrillic")).toBe("центр");
        expect(translit("shchastia", "toCyrillic")).toBe("щастя");
        expect(translit("yizhak", "toCyrillic")).toBe("їжак");
        expect(translit("ofira", "toCyrillic")).toBe("офіра");
    });
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

describe("searchDocument", () => {
    it("strips Markdown: links keep text and URL, images keep alt, code keeps content", () => {
        const doc = searchDocument(
            "Протокол Зефір",
            "[перейдіть](https://example.org/x) **жирний** `code` ![схема](img.png)",
        );
        const stems = doc.stems.split(" ");
        expect(stems).toContain("протокол");
        expect(stems).toContain("зефир");
        expect(stems).toContain("https://example.org/x");
        expect(stems).toContain("жирн");
        expect(stems).toContain("cod");
        expect(stems).toContain("схем");
        expect(stems).not.toContain("img.png");
    });

    it("separates title stems and collects distinct typo terms", () => {
        const doc = searchDocument("Доступ", "Доступу немає. Доступи закриті, доступ — 2 рази.");
        expect(doc.titleStems.split(" ")).toEqual(["доступ"]);
        expect(doc.terms).toContain("доступу");
        expect(doc.terms).not.toContain("2");
        expect(new Set(doc.terms).size).toBe(doc.terms.length);
    });

    it("keeps words over 64 characters out of the typo dictionary, but still indexes the rest of the text", () => {
        // search_terms.term is a btree primary key (about 2.7 KB per entry): one long word must never reach it.
        const doc = searchDocument("Довгий", `${"x".repeat(3300)} ${"b".repeat(64)} зефірний`, "");
        expect(doc.terms).toContain("зефірний");
        expect(doc.terms).toContain("b".repeat(64));
        expect(doc.terms.every((t) => t.length <= 64)).toBe(true);
        expect(isTypoWord("a".repeat(64))).toBe(true);
        expect(isTypoWord("a".repeat(65))).toBe(false);
        expect(isTypoWord("ж".repeat(65))).toBe(false);
    });

    it("markdownToPlain drops heading, list and table syntax", () => {
        expect(markdownToPlain("## Назва\n- пункт один\n| a | b |\n|---|---|")).toBe("Назва пункт один a b");
    });

    it("markdownToPlain drops callout markers and the bodies of chart, mermaid and math blocks, but keeps code", () => {
        const md = "> [!NOTE]\n> Текст поради.\n\n```chart\n{\"series\": []}\n```\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\n```math\n\\int_0^1 x\n```\n\n```js\nconst a = 1;\n```";
        expect(markdownToPlain(md)).toBe("Текст поради. const a = 1;");
        // Only a quote line starts a callout: the same words in running text stay.
        expect(markdownToPlain("Пишемо [!WARNING] тут.")).toBe("Пишемо [!WARNING] тут.");
    });
});

// ---------------------------------------------------------------------------
// Query parsing
// ---------------------------------------------------------------------------

describe("parseQuery", () => {
    it("builds AND clauses, prefixes the last term and quotes lexemes", () => {
        const q = parseQuery("доступи налаштув");
        expect(q.clauses).toHaveLength(2);
        expect(q.tsquery).toContain("'доступ'");
        expect(q.tsquery).toContain("'налаштув':*");
        expectValidTsquery(q.tsquery);
    });

    it("prefixes terms shorter than 4 characters", () => {
        const q = parseQuery("тег рік");
        expect(q.tsquery).toContain("'тег':*");
        expect(q.tsquery).toContain("'рик':*");
        const long = parseQuery("звіти доступ");
        expect(long.tsquery).toContain("'звит'");
        expect(long.tsquery).not.toContain("'звит':*");
    });

    it("applies exclusions to the tsquery", () => {
        const q = parseQuery("доступ -спам");
        expect(q.excluded).toHaveLength(1);
        expect(q.tsquery).toMatch(/& !'спам'$/);
    });

    it("OR and Ukrainian або join two words into one clause", () => {
        const a = parseQuery("доступ OR пароль");
        expect(a.clauses).toHaveLength(1);
        expect(a.tsquery).toContain("|");
        const b = parseQuery("доступ або пароль");
        expect(b.clauses).toHaveLength(1);
    });

    it("keeps quoted phrases as one clause with an ILIKE atom", () => {
        const q = parseQuery('"точна фраза" доступ');
        expect(q.clauses[0].kind).toBe("phrase");
        expect(q.atoms).toContain("точна фраза");
        expect(q.phrases).toHaveLength(1);
        expect(q.tsquery).toContain("&");
    });

    it("treats an unbalanced quote as a phrase running to the end", () => {
        const q = parseQuery('"непарна фраза');
        expect(q.atoms).toEqual(["непарна фраза"]);
        expectValidTsquery(q.tsquery);
    });

    it("parses filters and keeps unknown keys as words", () => {
        const q = parseQuery("space:HR tag:Інфра author:Іван in:title updated:>2026-01-01 is:stale http://x.ua/a");
        expect(q.filters.spaces).toEqual(["hr"]);
        expect(q.filters.tags).toEqual(["інфра"]);
        expect(q.filters.authors).toEqual(["іван"]);
        expect(q.filters.inTitle).toBe(true);
        expect(q.filters.updatedAfter).toBe("2026-01-01");
        expect(q.filters.stale).toBe(true);
        expect(q.warnings).toEqual([]);
        expect(q.highlightTerms).toContain("http://x.ua/a");
    });

    it("parses updated:<DATE and warns about bad dates", () => {
        expect(parseQuery("updated:<2025-06-01").filters.updatedBefore).toBe("2025-06-01");
        const bad = parseQuery("updated:>2026-13-45 доступ");
        expect(bad.filters.updatedAfter).toBeNull();
        expect(bad.warnings.length).toBeGreaterThan(0);
    });

    it("adds layout and transliteration alternatives as OR groups", () => {
        const layout = parseQuery("ljcnegb");
        expect(layout.clauses[0].lexemes.some((l) => l.origin === "layout" && l.terms[0] === "доступ")).toBe(true);
        const translitQ = parseQuery("dostup");
        expect(translitQ.clauses[0].lexemes.some((l) => l.origin === "translit" && l.terms[0] === "доступ")).toBe(true);
    });

    it("atoms (ticket ids, emails) are verbatim and not stemmed", () => {
        const q = parseQuery("CTR-9921 ivan.kashtan@example.org");
        expect(q.atoms).toEqual(["ctr-9921", "ivan.kashtan@example.org"]);
        expect(q.tsquery).toContain("'ctr-9921'");
        expect(q.tsquery).toContain("'ivan.kashtan@example.org'");
    });

    it("returns an empty tsquery for punctuation or negation only", () => {
        expect(parseQuery("!!!((").tsquery).toBe("");
        expect(parseQuery("-спам").tsquery).toBe("");
        expect(parseQuery("").tsquery).toBe("");
    });

    it("truncates very long input with a warning", () => {
        const q = parseQuery("доступ ".repeat(2000));
        expect(q.raw.length).toBeLessThanOrEqual(2000);
        expect(q.warnings.some((w) => w.includes("обрізано"))).toBe(true);
        expectValidTsquery(q.tsquery);
    });

    it("never throws on pathological inputs", () => {
        const inputs = [
            "а ".repeat(5000),
            '"'.repeat(10000),
            "-".repeat(10000),
            "(".repeat(3000) + ")".repeat(1000),
            "OR ".repeat(3000),
            "'''' \\\\ :* <-> & | !",
            "\u0000\u0001￿\ud800",
            "🙂🙂 доступ 🙂",
            undefined as unknown as string,
            null as unknown as string,
        ];
        for (const input of inputs) {
            const q = parseQuery(input);
            expectValidTsquery(q.tsquery);
        }
    });

    it("fuzz: 2000 random strings give valid tsqueries", () => {
        const rng = mulberry32(7);
        const pieces = [
            "a", "b", "я", "ї", "і", "ё", "-", '"', "'", "(", ")", "&", "|", "!", ":", "*", "<", ">", " ", "  ",
            "OR", "або", "space:", "tag:", "is:", "updated:>", "updated:<", "2026-01-01", "\\", "́", "é", "🙂",
            "\t", "`", "’", "%", "_", "@", ".", "/", "ljcnegb", "доступи", "CTR-9921", "3.14.2", "in:title",
        ];
        for (let n = 0; n < 2000; n++) {
            let s = "";
            const len = Math.floor(rng() * 30);
            for (let i = 0; i < len; i++) s += pieces[Math.floor(rng() * pieces.length)];
            const q = parseQuery(s);
            expectValidTsquery(q.tsquery);
            for (const c of q.clauses) expect(c.lexemes.length).toBeGreaterThan(0);
        }
    });
});

// ---------------------------------------------------------------------------
// Snippets
// ---------------------------------------------------------------------------

describe("bestSnippet", () => {
    it("highlights stem variants: доступи matches Доступу and доступи", () => {
        const md = "Доступу до системи немає. Ця сторінка про доступи.";
        const s = bestSnippet(md, ["доступи"], 240);
        expect(s.highlights).toHaveLength(2);
        expect(s.text.slice(s.highlights[0][0], s.highlights[0][1])).toBe("Доступу");
        expect(s.text.slice(s.highlights[1][0], s.highlights[1][1])).toBe("доступи");
    });

    it("picks the window with the most distinct terms", () => {
        const filler = "нічого тут немає ".repeat(30);
        const md = `${filler}Зефір і автентифікація разом.${filler}`;
        const s = bestSnippet(md, ["зефіру", "автентифікації"], 80);
        expect(s.text).toContain("Зефір");
        expect(s.text).toContain("автентифікація");
        expect(s.highlights.length).toBe(2);
    });

    it("respects maxLen (plus one ellipsis on each side) and adds ellipses at cuts", () => {
        const md = "слово ".repeat(200) + "доступ " + "слово ".repeat(200);
        const s = bestSnippet(md, ["доступу"], 120);
        expect(s.text.length).toBeLessThanOrEqual(120 + 2);
        expect(s.text.startsWith("…")).toBe(true);
        expect(s.text.endsWith("…")).toBe(true);
    });

    it("falls back to the beginning of the page without matches", () => {
        const s = bestSnippet("Перший абзац сторінки. Другий абзац.", ["зовсім-інше"], 20);
        expect(s.highlights).toEqual([]);
        expect(s.text.startsWith("Перший")).toBe(true);
    });

    it("never splits a surrogate pair", () => {
        const md = "🙂".repeat(300) + " доступ " + "🙂".repeat(300);
        for (const maxLen of [20, 41, 77, 120]) {
            const s = bestSnippet(md, ["доступу"], maxLen);
            expect(s.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        }
    });

    it("tolerates empty input and odd highlight terms", () => {
        expect(bestSnippet("", ["доступ"])).toEqual({ text: "", highlights: [] });
        expect(() => bestSnippet("текст", ["!!!", "", "\u0000"])).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// Fuzzy helpers and ranking
// ---------------------------------------------------------------------------

describe("fuzzy helpers", () => {
    it("damerauLevenshtein counts transpositions as one edit", () => {
        expect(damerauLevenshtein("досткп", "доступ")).toBe(1);
        expect(damerauLevenshtein("онбордниг", "онбординг")).toBe(1);
        expect(damerauLevenshtein("ab", "ba")).toBe(1);
        expect(damerauLevenshtein("kitten", "sitting")).toBe(3);
    });

    it("damerauLevenshtein exits early above the bound", () => {
        expect(damerauLevenshtein("abcdef", "uvwxyz", 2)).toBe(3);
        expect(damerauLevenshtein("abc", "abcdefgh", 2)).toBe(3);
    });

    it("suggestCorrections ranks by distance, then frequency, and skips exact matches", () => {
        expect(suggestCorrections("досткп", ["доступ", "доступу", "онбординг"])[0]).toBe("доступ");
        expect(suggestCorrections("онбордниг", ["онбординг", "онбордингу"])[0]).toBe("онбординг");
        expect(suggestCorrections("доступ", ["доступ", "доступи"])).toEqual(["доступи"]);
        const freq = new Map([["роки", 5], ["рот", 9]]);
        expect(suggestCorrections("рок", ["роки", "рот"], 2, freq)).toEqual(["рот", "роки"]);
    });
});

describe("rankScore", () => {
    const base: RankFeatures = {
        titleCoverage: 0, headingCoverage: 0, bodyCoverage: 0, tagCoverage: 0, coverage: 0,
        titleExact: false, titlePrefix: false, phraseMatch: false, typoSimilarity: 0, rarity: 0,
        bodyHits: 0, ageDays: 0, stale: false,
    };

    it("a title hit outranks a body-only hit", () => {
        const title = rankScore({ ...base, titleCoverage: 1, bodyCoverage: 1, coverage: 1 });
        const body = rankScore({ ...base, bodyCoverage: 1, coverage: 1 });
        expect(title).toBeGreaterThan(body);
    });

    it("full coverage outranks partial coverage", () => {
        const full = rankScore({ ...base, bodyCoverage: 1, coverage: 1 });
        const half = rankScore({ ...base, bodyCoverage: 0.5, coverage: 0.5 });
        expect(full).toBeGreaterThan(half);
    });

    it("stale pages and old pages score lower; exact title is the top bonus", () => {
        const fresh = rankScore({ ...base, bodyCoverage: 1, coverage: 1 });
        const stale = rankScore({ ...base, bodyCoverage: 1, coverage: 1, stale: true });
        expect(stale).toBeLessThan(fresh);
        const old = rankScore({ ...base, bodyCoverage: 1, coverage: 1, ageDays: 2000 });
        expect(old).toBeLessThan(fresh);
        expect(rankScore({ ...base, titleExact: true, coverage: 1 })).toBeGreaterThan(rankScore({ ...base, titlePrefix: true, coverage: 1 }));
    });

    it("tolerates non-finite features", () => {
        expect(Number.isFinite(rankScore({ ...base, bodyHits: Number.NaN, ageDays: Number.POSITIVE_INFINITY }))).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Corpus for the tokenize benchmark (timing is in perf-search-core.test.ts)
// ---------------------------------------------------------------------------

describe("tokenize + stem over 1 MB", () => {
    it("the generated Ukrainian text is at least 1 MB and yields more than 100 000 stems", () => {
        const text = megabyteUkrainianText();
        expect(text.length).toBeGreaterThanOrEqual(1_000_000);
        let count = 0;
        for (const t of tokenize(text)) {
            stem(t);
            count++;
        }
        expect(count).toBeGreaterThan(100_000);
    });
});

// ---------------------------------------------------------------------------
// Needle in a haystack (query timing is in perf-search-core.test.ts)
// ---------------------------------------------------------------------------

describe("needle in a haystack", () => {
    const index = buildIndex();
    const rank = makeRanker(index);

    it("the corpus has 3000 generated pages and 15 needles", () => {
        expect(index.docs.length).toBe(3015);
        expect(index.docs.filter((d) => d.id.startsWith("needle-")).length).toBe(15);
    });

    it("each needle is found by its query at the required rank", () => {
        const report: string[] = [];
        for (const { q, kind, needle, top } of NEEDLE_QUERIES) {
            const ranked = rank(q);
            const pos = ranked.findIndex((r) => r.id === `needle-${needle}`);
            report.push(`${kind} "${q}" -> #${pos + 1}`);
            expect(pos, `needle ${needle} for "${q}"; ${report.join("; ")}`).toBeGreaterThanOrEqual(0);
            expect(pos, `needle ${needle} for "${q}"`).toBeLessThan(top);
        }
    });
});

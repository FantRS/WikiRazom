/**
 * ReDoS and pathological-input wall-clock budgets. Three groups:
 *  1. regexes reached through exported code paths (services, attachments, smtp, outbound, markdown), run end to end;
 *  2. regex literals that are private to their module, copied verbatim with their source location; each runs on the
 *     same 100 KB adversarial input and must finish within 50 ms (a copy can drift: keep it in step with the source);
 *  3. normalizeMarkdown on pathological Markdown, against a time budget derived from a realistic 100 KB document.
 *
 * Adversarial inputs are 100 000 characters. Each case has a benign control of the same size, so a slow control
 * points at the harness, not at the regex. The result checks for the same inputs are in redos-inputs.test.ts.
 */
import { performance } from "node:perf_hooks";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkUpload } from "../src/attachments.js";
import { type Db, newId, openDb } from "../src/db.js";
import { normalizeMarkdown } from "../src/markdown.js";
import { isPrivateAddress } from "../src/outbound.js";
import { isPlainAddress } from "../src/smtp.js";
import { backfillSearchIndex } from "../src/search/store.js";
import { createServices, stripMarkdown } from "../src/services.js";
import type { Actor } from "../src/types.js";

const N = 100_000;
const REGEX_BUDGET_MS = 50;
const MD_TIMEOUT = 300_000;

function ms(fn: () => unknown): number {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
}

async function msAsync(fn: () => Promise<unknown>): Promise<number> {
    const t0 = performance.now();
    await fn();
    return performance.now() - t0;
}

/** Each adversarial input paired with the benign control of the same length. */
const CASES: { name: string; adversarial: string; control: string }[] = [
    { name: "a@ + 50 000 x \"b.\" + @", adversarial: "a@" + "b.".repeat(50_000) + "@", control: "a@" + "b.".repeat(49_999) + "bc.d" },
    { name: "\"[\" x 100 000", adversarial: "[".repeat(N), control: "a".repeat(N) },
    { name: "\"[](\" x 33 000", adversarial: "[](".repeat(33_000), control: "a(".repeat(N / 2) },
    { name: "space run inside a word", adversarial: "a" + " ".repeat(N) + "b", control: "a" + "b".repeat(N) },
    { name: "slash run after a host", adversarial: "https://x" + "/".repeat(N) + "a", control: "https://x" + "a".repeat(N) },
    { name: "\"<\" x 100 000", adversarial: "<".repeat(N), control: "a".repeat(N) },
    { name: "Bearer header with spaces", adversarial: "Bearer " + "a ".repeat(N / 2) + "!", control: "Bearer " + "a".repeat(N) },
    { name: "Bearer then a run of spaces", adversarial: "Bearer" + " ".repeat(N) + "x y", control: "Bearer " + "a".repeat(N) },
    { name: "dotted file name", adversarial: "a." + "b.".repeat(N / 2) + " ", control: "a" + "b".repeat(N) },
    { name: "long dot run", adversarial: ".".repeat(N) + "x", control: "x".repeat(N) },
    { name: "long control-free word", adversarial: "a".repeat(N) + "@", control: "a".repeat(N) },
    { name: "digit run", adversarial: "9".repeat(N) + "x", control: "9".repeat(10) },
];

// ---- 1. exported code paths ----------------------------------------------------

let db: Db;
let svc: ReturnType<typeof createServices>;
let admin: Actor;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'admin-redos@test.local', 'Адмін', 'x', TRUE)", [id]);
    admin = { type: "user", id, name: "Адмін", email: "admin-redos@test.local", isAdmin: true };
}, 120_000);

afterAll(async () => {
    await db?.close();
});

describe("1. regexes on exported code paths (end to end)", () => {
    it("EMAIL_RE (services.ts:52) via createUser: 100 KB address refused in under 50 ms", async () => {
        const adv = "a@" + "b.".repeat(50_000) + "@";
        const ctl = "a@" + "b.".repeat(49_999) + "bc.d";
        const tAdv = await msAsync(() => svc.createUser(admin, { email: adv, name: "Т", password: "password-123" }).catch(() => null));
        const tCtl = await msAsync(() => svc.createUser(admin, { email: ctl, name: "Т", password: "password-123" }).catch(() => null));
        expect(tAdv, `createUser with a 100 KB address took ${tAdv.toFixed(1)} ms (control ${tCtl.toFixed(1)} ms)`).toBeLessThan(REGEX_BUDGET_MS);
    });

    it("EMAIL_RE/createSpace SLUG_RE (services.ts:51): 100 KB key refused in under 50 ms", async () => {
        const t = await msAsync(() => svc.createSpace(admin, { key: "a".repeat(N) + "!", name: "Т" }).catch(() => null));
        expect(t, `createSpace with a 100 KB key took ${t.toFixed(1)} ms`).toBeLessThan(REGEX_BUDGET_MS);
    });

    it("stripMarkdown link pattern (services.ts:337) via search: 100 KB of \"[\" in a matched page under 50 ms", async () => {
        const spaceId = newId();
        await db.query("INSERT INTO spaces (id, key, name, created_by) VALUES ($1, $2, 'Пошук', $3)", [spaceId, `RX${Date.now().toString(36)}`, admin.id]);
        const adv = newId();
        const ctl = newId();
        await db.query("INSERT INTO pages (id, space_id, title, content_md) VALUES ($1, $2, 'zzqadversarial', $3), ($4, $2, 'zzqcontrol', $5)", [
            adv,
            spaceId,
            "[".repeat(N) + " zzqadversarial",
            ctl,
            "a".repeat(N) + " zzqcontrol",
        ]);
        await backfillSearchIndex(db); // raw rows have no stems yet
        const tAdv = await msAsync(() => svc.search(admin, "zzqadversarial", { limit: 5 }));
        const tCtl = await msAsync(() => svc.search(admin, "zzqcontrol", { limit: 5 }));
        expect(tAdv, `search over a 100 KB page of "[" took ${tAdv.toFixed(1)} ms (control ${tCtl.toFixed(1)} ms)`).toBeLessThan(REGEX_BUDGET_MS);
    }, 120_000);

    it("search with a 100 KB query string (REST accepts any length): under 500 ms", async () => {
        const q = "слово ".repeat(N / 6);
        const t = await msAsync(() => svc.search(admin, q, { limit: 5 }));
        expect(t, `search with a 100 KB query took ${t.toFixed(0)} ms`).toBeLessThan(500);
    });

    it("sanitizeFileName (attachments.ts:112) via checkUpload: 100 KB names under 50 ms", () => {
        const data = new Uint8Array(Buffer.from("hello, world"));
        for (const c of CASES) {
            const t = ms(() => checkUpload({ fileName: c.adversarial, mimeType: "text/plain", data }));
            expect(t, `${c.name}: checkUpload took ${t.toFixed(1)} ms`).toBeLessThan(REGEX_BUDGET_MS);
        }
    });

    it("isPlainAddress (smtp.ts:51) ADDRESS pattern: adversarial 254-character addresses under 50 ms", () => {
        const adversarial = ["a".repeat(60) + "@" + "a-".repeat(60) + "!", "a." .repeat(120) + "@" + "a".repeat(61) + ".".repeat(60) + "!", "a@" + "a-".repeat(120) + "x"];
        for (const a of adversarial) {
            const t = ms(() => isPlainAddress(a));
            expect(t, `isPlainAddress took ${t.toFixed(2)} ms`).toBeLessThan(REGEX_BUDGET_MS);
        }
        // Longer than 254 characters is refused before the pattern runs.
        const t = ms(() => isPlainAddress("a@" + "b.".repeat(N / 2)));
        expect(t).toBeLessThan(REGEX_BUDGET_MS);
    });

    it("isPrivateAddress (outbound.ts:77) on a 100 KB host string under 50 ms", () => {
        const t = ms(() => isPrivateAddress("[" + "a:".repeat(N / 2) + "]"));
        expect(t, `isPrivateAddress took ${t.toFixed(2)} ms`).toBeLessThan(REGEX_BUDGET_MS);
    });
});

describe("2. regex literals copied from their modules (same input, 50 ms budget)", () => {
    // Each entry: the literal as written in the source, where it lives, and the operation applied to the input.
    const literals: { where: string; name: string; run: (s: string) => unknown }[] = [
        { where: "markdown.ts:19", name: "trailing whitespace of normalized Markdown (trimEnd; was /\\s+$/)", run: (s) => s.trimEnd() },
        // Mirrors of the linear replacements: trimTrailingSlashes (studio.ts, digest.ts) and bareAddress (smtp.ts).
        {
            where: "studio.ts, digest.ts",
            name: "strip trailing slashes from a base URL (linear loop; was a /+$ regex)",
            run: (s) => {
                let end = s.length;
                while (end > 0 && s[end - 1] === "/") end--;
                return s.slice(0, end);
            },
        },
        {
            where: "smtp.ts",
            name: "bare address from a display name (indexOf; was a <([^>]+)> regex)",
            run: (s) => {
                const open = s.indexOf("<");
                const close = open === -1 ? -1 : s.indexOf(">", open + 1);
                return close > open + 1 ? s.slice(open + 1, close) : s;
            },
        },
        { where: "http.ts:184, mcp.ts:64", name: "/^Bearer\\s+(\\S+)\\s*$/i (Authorization header)", run: (s) => /^Bearer\s+(\S+)\s*$/i.exec(s) },
        { where: "studio.ts:84", name: "/^Bearer\\s+(\\S+)$/i (studio bearer)", run: (s) => /^Bearer\s+(\S+)$/i.exec(s) },
        { where: "outbound.ts:78", name: "/^\\[|\\]$/g (IPv6 brackets)", run: (s) => s.replace(/^\[|\]$/g, "") },
        { where: "attachments.ts:123", name: "/\\.[^.]+$/ (extension test)", run: (s) => /\.[^.]+$/.test(s) },
        { where: "attachments.ts:134", name: "/[^\\x20-\\x7e]/g (ASCII fallback name)", run: (s) => s.replace(/[^\x20-\x7e]/g, "_") },
        { where: "attachments.ts:117", name: "control and bidi characters in file names", run: (s) => s.replace(/[\x00-\x1f\x7f"<>:|?*​-‏‪-‮⁦-⁩﻿]/g, "_") },
        { where: "services.ts:329-331", name: "/^\\.+$/ (path segment that is only dots)", run: (s) => /^\.+$/.test(s) },
        { where: "services.ts:stripMarkdown", name: "Markdown links in snippets (linear pass; was /!?\\[([^\\]]*)\\]\\([^)]*\\)/g)", run: (s) => stripMarkdown(s) },
        { where: "services.ts:338", name: "/[#*`>[\\]()_]/g (Markdown punctuation)", run: (s) => s.replace(/[#*`>[\]()_]/g, "") },
        { where: "services.ts:1803", name: "/[\\\\%_]/g (LIKE escaping)", run: (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`) },
        { where: "routes/pages.ts:12", name: "/^[0-9]{1,10}$/ (version text)", run: (s) => /^[0-9]{1,10}$/.test(s) },
        { where: "routes/diagrams.ts:20", name: "/[\\u0000-\\u001f\\u007f-\\u009f]/ (control characters)", run: (s) => /[\u0000-\u001f\u007f-\u009f]/.test(s) },
        { where: "smtp.ts:40", name: "/^[\\x20-\\x7e]*$/ (ASCII header test)", run: (s) => /^[\x20-\x7e]*$/.test(s) },
        { where: "smtp.ts:43", name: "/.{76}/g (base64 line folding)", run: (s) => s.replace(/.{76}/g, "$&\r\n") },
        { where: "smtp.ts:219", name: "/(^|\\r\\n)\\./g (dot stuffing)", run: (s) => s.replace(/(^|\r\n)\./g, "$1..") },
        { where: "smtp.ts:124", name: "/^\\d{3}( |$)/ (SMTP reply code)", run: (s) => /^\d{3}( |$)/.test(s) },
        { where: "markdown.ts:30", name: "/^\\s*(```|~~~)/ (fence test per line)", run: (s) => /^\s*(```|~~~)/.test(s) },
        { where: "studio.ts:28", name: "/^\\/api\\/auth\\/(login|setup|password|profile|oidc\\/.*)$/", run: (s) => /^\/api\/auth\/(login|setup|password|profile|oidc\/.*)$/.test(s) },
        { where: "studio.ts:29", name: "/^\\/api\\/admin\\/(users|tokens)(\\/.*)?$/", run: (s) => /^\/api\/admin\/(users|tokens)(\/.*)?$/.test(s) },
        { where: "studio.ts:198", name: "/\\/(comments|votes)$/", run: (s) => /\/(comments|votes)$/.test(s) },
        { where: "studio.ts:258", name: "/^\\/api\\/files\\/[^/]+$/", run: (s) => /^\/api\/files\/[^/]+$/.test(s) },
        { where: "scripts/tar.ts:88,94,97", name: "/\\0.*$/s (NUL-terminated header field)", run: (s) => s.replace(/\0.*$/s, "") },
        { where: "db.ts:30", name: "/;\\s*$/m (schema split)", run: (s) => s.split(/;\s*$/m) },
        { where: "web/src/components/SpaceFormModal.tsx:15", name: "/^[A-Z][A-Z0-9_-]{1,15}$/ (space key, web)", run: (s) => /^[A-Z][A-Z0-9_-]{1,15}$/.test(s) },
        { where: "web/src/diagrams.ts:21", name: "/^#p-([^~\\s]+)/ (studio hash, web)", run: (s) => /^#p-([^~\s]+)/.exec(s) },
        { where: "web/src/diagrams.ts:27", name: "/[\\\\[\\]]/g and /\\s+/g (link label escape, web)", run: (s) => s.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ") },
        { where: "web/src/components/DiagramEmbedCard.tsx:15", name: "/^Схема:\\s*/ (embed label, web)", run: (s) => s.replace(/^Схема:\s*/, "") },
        { where: "web/src/components/AppLayout.tsx:134", name: "/\\s+/ split (search words, web)", run: (s) => s.split(/\s+/) },
    ];

    for (const lit of literals) {
        it(`${lit.where}: ${lit.name}`, () => {
            const inputs = [
                "a".repeat(N) + "!",
                " ".repeat(N) + "x",
                "/".repeat(N) + "x",
                "<".repeat(N) + "x",
                "[".repeat(N) + "x",
                "](".repeat(N / 2),
                "a ".repeat(N / 2) + "!",
                "\u0000".repeat(N) + "x",
                "aaaa.".repeat(N / 5) + " ",
                "9".repeat(N) + "x",
            ];
            let worst = 0;
            let worstIn = "";
            for (const input of inputs) {
                const t = ms(() => lit.run(input));
                if (t > worst) {
                    worst = t;
                    worstIn = input.slice(0, 12).replace(/\u0000/g, "\\0") + "…";
                }
            }
            expect(worst, `${lit.where} took ${worst.toFixed(1)} ms on ${JSON.stringify(worstIn)}`).toBeLessThan(REGEX_BUDGET_MS);
        });
    }
});

describe("3. normalizeMarkdown on pathological Markdown", () => {
    const realistic = (() => {
        const unit = "## Розділ\n\nТекст абзацу з **жирним** і _курсивом_ та [посиланням](https://example.com).\n\n- пункт один\n- пункт два\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n";
        return unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
    })();
    let budget = 0;

    beforeAll(async () => {
        // normalizeMarkdown skips the converter above CANONICAL_MAX_CHARS, so the baseline runs the converter itself on the
        // realistic document (the cost the budget was derived from), not the stored-as-written path.
        const editor = ServerBlockNoteEditor.create();
        await editor.blocksToMarkdownLossy(await editor.tryParseMarkdownToBlocks("x")); // builds the converter once
        const t0 = performance.now();
        await editor.blocksToMarkdownLossy(await editor.tryParseMarkdownToBlocks(realistic));
        const baseline = performance.now() - t0;
        // Generous: five times what a realistic 100 KB document costs, never below one second.
        budget = Math.max(1000, 5 * baseline);
        console.log(`[perf] normalizeMarkdown realistic 100 KB: ${baseline.toFixed(0)} ms, budget ${budget.toFixed(0)} ms`);
    }, MD_TIMEOUT);

    const cases: { name: string; md: string }[] = [
        { name: "\"- \" x 100 000 (100k list markers on one line)", md: "- ".repeat(100_000) },
        { name: "\"> \" x 100 000 (100k quote markers)", md: "> ".repeat(100_000) },
        { name: "\"1. \" x 100 000 (ordered markers)", md: "1. ".repeat(100_000) },
        {
            name: "nested list, depth 300 (indent grows per line)",
            md: Array.from({ length: 300 }, (_, d) => `${"  ".repeat(d)}- пункт ${d}`).join("\n"),
        },
        { name: "10 000 backticks, unclosed", md: "`".repeat(10_000) },
        { name: "10 000 backticks around a word", md: "`".repeat(10_000) + "x" + "`".repeat(10_000) },
        { name: "\"*\" x 100 000 (emphasis markers)", md: "*".repeat(N) },
        { name: "\"[\" x 100 000 (unclosed link)", md: "[".repeat(N) },
        { name: "\"~~~\" fences, 2 000 pairs", md: "~~~\nx\n~~~\n".repeat(2_000) },
        {
            name: "table, 5 000 rows",
            md: "| a | b |\n|---|---|\n" + "| x | y |\n".repeat(5_000),
        },
        {
            name: "table, 2 000 columns",
            md: "|" + " c |".repeat(2_000) + "\n|" + "---|".repeat(2_000) + "\n|" + " v |".repeat(2_000),
        },
        { name: "a space run of 100 000 inside a line", md: "a" + " ".repeat(N) + "b" },
        { name: "a tab run of 100 000 inside a line", md: "a" + "\t".repeat(N) + "b" },
    ];

    for (const c of cases) {
        it(`${c.name}: under the budget`, async () => {
            const t = await msAsync(() => normalizeMarkdown(c.md));
            expect(t, `normalizeMarkdown took ${t.toFixed(0)} ms, budget ${budget.toFixed(0)} ms`).toBeLessThan(budget);
        }, MD_TIMEOUT);
    }
});

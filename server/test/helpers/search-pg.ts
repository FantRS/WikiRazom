/**
 * Shared fixture for the PostgreSQL search tests: an embedded PostgreSQL server with 3000 pages (1000 readable by the
 * reader, 2000 in a hidden space), filled with the same deterministic corpus on every run.
 *
 * Query counting: a search is measured by the queries issued inside its own async context (AsyncLocalStorage), not by
 * every query the database sees. The search indexer's sweep and term-count flush run on timers in the same process and
 * use the same Db; their queries are not part of the search call and must not be counted.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Services } from "../../src/contract.js";
import { type Db, newId, openDb } from "../../src/db.js";
import { flushSearchIndex } from "../../src/search/indexer.js";
import { backfillSearchIndex } from "../../src/search/store.js";
import { createServices } from "../../src/services.js";
import type { Actor } from "../../src/types.js";
import { initdbArgs } from "../../scripts/pg-initdb.js";

export interface SearchCorpus {
    svc: Services;
    reader: Actor;
    admin: Actor;
    /** Pages indexed by the backfill (3000 expected). */
    backfilled: number;
    /** The database handle the tests query directly. */
    db: Db;
    close: () => Promise<void>;
}

/** Deterministic PRNG so the corpus is the same on every run. */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const CONSONANTS = "бвгджзклмнпрстфхцчшщ";
const VOWELS = "аеиіоуяю";

function randomWord(rng: () => number): string {
    const syllables = 2 + Math.floor(rng() * 3);
    let w = "";
    for (let i = 0; i < syllables; i++) w += CONSONANTS[Math.floor(rng() * CONSONANTS.length)] + VOWELS[Math.floor(rng() * VOWELS.length)];
    return w;
}

/** The query count of the search call running in this async context, if one is being measured. */
const measuring = new AsyncLocalStorage<{ n: number }>();

/** Wraps a Db so that each round trip (a transaction counts once) is added to the measured search, if any. */
function meter(inner: Db): Db {
    const bump = (): void => {
        const box = measuring.getStore();
        if (box) box.n++;
    };
    const wrap = (d: Db): Db => ({
        pooled: d.pooled, inTx: d.inTx,
        query: (s, p) => {
            bump();
            return d.query(s, p);
        },
        one: (s, p) => {
            bump();
            return d.one(s, p);
        },
        tx: (fn) => {
            bump();
            return d.tx((t) => fn(wrap(t)));
        },
        close: () => d.close(),
    });
    return wrap(inner);
}

/** Runs one search call and returns its result with the number of queries it issued. */
export async function countQueries<T>(run: () => Promise<T>): Promise<{ value: T; queries: number }> {
    const box = { n: 0 };
    const value = await measuring.run(box, run);
    return { value, queries: box.n };
}

/**
 * Query counts of `n` runs of one search, after a warm-up run. Pending indexing and term counts are written first, so
 * they are not left for the measured runs.
 */
export async function queryCounts(run: () => Promise<unknown>, n: number): Promise<number[]> {
    await flushSearchIndex();
    await countQueries(run);
    const counts: number[] = [];
    for (let k = 0; k < n; k++) counts.push((await countQueries(run)).queries);
    return counts;
}

/** Wall-clock p95 (ms) and query counts of `n` runs of one search, after a warm-up run. */
export async function timedSearch(run: () => Promise<unknown>, n = 25): Promise<{ p95: number; queries: number[] }> {
    await flushSearchIndex();
    await countQueries(run);
    const times: number[] = [];
    const queries: number[] = [];
    for (let k = 0; k < n; k++) {
        const t0 = performance.now();
        const got = await countQueries(run);
        times.push(performance.now() - t0);
        queries.push(got.queries);
    }
    times.sort((a, b) => a - b);
    return { p95: times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)], queries };
}

/** Starts PostgreSQL in a temporary directory and fills it with the corpus. Requires the embedded-postgres binaries. */
export async function startSearchCorpus(): Promise<SearchCorpus> {
    const dir = mkdtempSync(join(tmpdir(), "wrz-search-pg-"));
    const port = 61000 + Math.floor(Math.random() * 3000);
    const bin = join(
        dirname(createRequire(import.meta.url).resolve(`@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`)),
        "..",
        "native",
        "bin",
    );
    const exe = (name: string) => join(bin, process.platform === "win32" ? `${name}.exe` : name);
    const pwFile = join(dir, "pw.txt");
    writeFileSync(pwFile, "wrz");
    execFileSync(exe("initdb"), initdbArgs(join(dir, "data"), "wrz", pwFile), { stdio: "ignore" });
    const pgCtl = () => execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"], { stdio: "ignore" });
    execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${port}`, "-l", join(dir, "log.txt"), "-w", "start"], { stdio: "ignore" });
    const { default: pgLib } = await import("pg");
    const c = new pgLib.Client({ connectionString: `postgres://wrz:wrz@127.0.0.1:${port}/postgres` });
    await c.connect();
    await c.query("CREATE DATABASE wrz_search");
    await c.end();

    const db = await openDb({ url: `postgres://wrz:wrz@127.0.0.1:${port}/wrz_search` });
    const adminId = newId();
    const readerId = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'admin-pg@test.local', 'Адмін', 'x', TRUE)", [adminId]);
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, 'reader-pg@test.local', 'Читач', 'x', FALSE)", [readerId]);
    const admin: Actor = { type: "user", id: adminId, name: "Адмін", email: "admin-pg@test.local", isAdmin: true };
    const reader: Actor = { type: "user", id: readerId, name: "Читач", email: "reader-pg@test.local", isAdmin: false };
    const pubSpace = newId();
    const hidSpace = newId();
    await db.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'PUBPG', 'Публічний'), ($2, 'HIDPG', 'Закритий')", [pubSpace, hidSpace]);
    await db.query(
        "INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')",
        [newId(), pubSpace, readerId],
    );

    // 3000 raw pages (no stem columns yet): 1000 readable, 2000 in the hidden space. Words repeat across pages.
    const rng = mulberry32(20260516);
    const vocab: string[] = [];
    while (vocab.length < 4000) vocab.push(randomWord(rng));
    const pick = (): string => vocab[Math.floor(vocab.length * rng() ** 2)];
    const bodyOf = (extra: string): string => {
        const words: string[] = [];
        for (let i = 0; i < 160; i++) words.push(rng() < 0.2 ? "і" : pick());
        return `${words.join(" ")}. ${extra}`;
    };
    const rows: [string, string, string, string][] = [];
    for (let i = 0; i < 3000; i++) {
        const pub = i < 1000;
        const extra = pub ? (i < 3 ? "навантаження зефірбурштин" : "навантаження") : "навантаження прихованийтермін";
        rows.push([newId(), pub ? pubSpace : hidSpace, `${pick()} ${pick()}`, bodyOf(extra)]);
    }
    for (let b = 0; b < rows.length; b += 200) {
        const chunk = rows.slice(b, b + 200);
        const values: unknown[] = [];
        const sql = chunk
            .map((r, k) => {
                values.push(r[0], r[1], r[2], r[3]);
                const o = k * 4;
                return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4})`;
            })
            .join(", ");
        await db.query(`INSERT INTO pages (id, space_id, title, content_md) VALUES ${sql}`, values);
    }
    // Raw rows have no stems: the backfill fills them, as it does for an upgraded wiki.
    const backfilled = await backfillSearchIndex(db);
    // The backfill rewrote every row once: vacuum leaves the dead versions out of the scans, as autovacuum would.
    await db.query("VACUUM ANALYZE pages");
    await db.query("ANALYZE search_terms");

    const svc = createServices(meter(db));
    return {
        svc,
        reader,
        admin,
        backfilled,
        db,
        close: async () => {
            await db.close();
            pgCtl();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

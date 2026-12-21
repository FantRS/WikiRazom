/**
 * The search indexer never waits for a row lock on PostgreSQL. A batch that meets a page another transaction holds skips
 * that page, returns it as missing, and the indexer retries it after the commit. A batch that waited while it held its
 * other rows could close a wait cycle with a move, create or delete, and that request would fail with a deadlock error.
 * PGlite serializes everything, so these tests need a real server. Uses the embedded-postgres binaries; skip with SKIP_PG=1.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, newId, openDb } from "../src/db.js";
import { flushSearchIndex, scheduleIndex } from "../src/search/indexer.js";
import { indexBatch } from "../src/search/store.js";
import { initdbArgs } from "../scripts/pg-initdb.js";

const skip = process.env.SKIP_PG === "1";
const TIMED_OUT = Symbol("timed out");

/** The value of `p`, or TIMED_OUT when it is still pending after `ms`. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms);
    });
    try {
        return await Promise.race([p, late]);
    } finally {
        clearTimeout(timer);
    }
}

async function waitFor(cond: () => Promise<boolean>, ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (!(await cond())) {
        if (Date.now() > until) throw new Error(`the condition was not met within ${ms} ms`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

describe.skipIf(skip)("search indexer on PostgreSQL: rows held by another transaction", () => {
    let pgCtl: (() => void) | undefined;
    let dir: string;
    let db: Db;
    let holder: Client;
    let spaceId: string;
    let seq = 0;

    /** A page inserted without stems, so the indexer has work to do. No write is scheduled for it. */
    async function rawPage(title: string, body: string): Promise<string> {
        const id = newId();
        await db.query("INSERT INTO pages (id, space_id, title, content_md) VALUES ($1, $2, $3, $4)", [id, spaceId, `${title} ${++seq}`, body]);
        return id;
    }

    const stemsOf = async (id: string): Promise<string | null | undefined> =>
        (await db.one<{ search_stems: string | null }>("SELECT search_stems FROM pages WHERE id = $1", [id]))?.search_stems;

    /** Takes the row lock a write takes (SELECT ... FOR UPDATE) and keeps it until ROLLBACK. */
    async function holdRow(id: string): Promise<void> {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM pages WHERE id = $1 FOR UPDATE", [id]);
    }

    /** Ends the holder's transaction. Safe to call when it is already over. */
    const releaseHolder = (): Promise<unknown> => holder.query("ROLLBACK").catch(() => undefined);

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), "wrz-indexer-locks-"));
        const port = 63000 + Math.floor(Math.random() * 1000);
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
        pgCtl = () => execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "stop"], { stdio: "ignore" });
        execFileSync(exe("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${port}`, "-l", join(dir, "log.txt"), "-w", "start"], { stdio: "ignore" });
        const { default: pgLib } = await import("pg");
        const admin = new pgLib.Client({ connectionString: `postgres://wrz:wrz@127.0.0.1:${port}/postgres` });
        await admin.connect();
        await admin.query("CREATE DATABASE wrz_indexer_locks");
        await admin.end();
        const url = `postgres://wrz:wrz@127.0.0.1:${port}/wrz_indexer_locks`;
        db = await openDb({ url });
        holder = new pgLib.Client({ connectionString: url });
        await holder.connect();
        spaceId = newId();
        await db.query("INSERT INTO spaces (id, key, name) VALUES ($1, 'LCK', 'Блокування')", [spaceId]);
    }, 180_000);

    afterAll(async () => {
        await releaseHolder();
        await holder?.end();
        await flushSearchIndex();
        await db?.close();
        pgCtl?.();
        rmSync(dir, { recursive: true, force: true });
    }, 60_000);

    it("a batch skips a page another transaction holds and indexes the rest without waiting", async () => {
        const free = await rawPage("Вільна", "вільнийтекст");
        const held = await rawPage("Зайнята", "зайнятийтекст");
        await holdRow(held);
        try {
            const out = await within(db.tx((t) => indexBatch(t, [free, held])), 5_000);
            if (out === TIMED_OUT) throw new Error("indexBatch waited for a row that another transaction holds");
            expect(out.missing).toEqual([held]);
            expect(await stemsOf(free)).not.toBeNull();
            expect(await stemsOf(held)).toBeNull();
        } finally {
            await releaseHolder();
        }
    }, 30_000);

    it("the indexer indexes a page it skipped once the other transaction ends", async () => {
        const free = await rawPage("Черга один", "чергаоднотекст");
        const held = await rawPage("Черга два", "чергадватекст");
        await holdRow(held);
        try {
            scheduleIndex(db, [free, held]);
            // The batch does not wait on the held page: the free one is indexed while the lock is still held.
            await waitFor(async () => (await stemsOf(free)) !== null, 5_000);
            expect(await stemsOf(held)).toBeNull();
        } finally {
            await releaseHolder();
        }
        await flushSearchIndex();
        expect(await stemsOf(held)).not.toBeNull();
    }, 30_000);

    it("a write that needs a page the batch holds waits for the batch and does not deadlock with it", async () => {
        // The move's shape: the write holds the moved page (`held`) and then needs `free`, a page the batch has locked.
        // A batch that blocked on `held` while it held `free` would close the cycle: the batch waits on the write, the write on the batch.
        const free = await rawPage("Вільна дві", "вільнадвітекст");
        const held = await rawPage("Тримана", "триманатекст");
        await holdRow(held);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let batched: () => void = () => undefined;
        const reached = new Promise<void>((resolve) => {
            batched = resolve;
        });
        const batch = db.tx(async (t) => {
            const out = await indexBatch(t, [free, held]);
            batched();
            await gate; // the batch keeps its lock on `free` until the write below is waiting for it
            return out;
        });
        try {
            if ((await within(reached, 5_000)) === TIMED_OUT) throw new Error("indexBatch waited for a row that another transaction holds");
            const write = holder.query("UPDATE pages SET title = title WHERE id = $1", [free]);
            write.catch(() => undefined); // awaited below; this only keeps a failure during the pause from going unhandled
            await new Promise((resolve) => setTimeout(resolve, 100));
            release();
            // Both sides finish: a deadlock would reject one of them with 40P01.
            await Promise.all([batch, write]);
        } finally {
            release();
            await releaseHolder();
            await batch.catch(() => undefined);
        }
        expect(await stemsOf(free)).not.toBeNull();
    }, 30_000);
});

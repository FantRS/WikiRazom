import { expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { accessCache } from "../src/permissions.js";

it("Об’єднує читачів до старту SQL, але не після відкликання доступу", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const db = { pooled: true, query: async () => {
        const version = ++calls;
        if (version === 1) await gate;
        return [{ k: "g", v: version, sid: null }];
    } } as unknown as Db;
    const pair = Promise.all([accessCache(db), accessCache(db)]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(calls).toBe(1);
    expect((await accessCache(db))?.version).toBe(2);
    release();
    expect((await pair).map(c => c?.version)).toEqual([1, 1]);
    expect((await accessCache(db))?.version).toBe(3);
    expect(await accessCache({ ...db, inTx: true })).toBeUndefined();
    expect(calls).toBe(3);
});

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { openDb, type Db } from "../src/db.js";
import { collectionName, encoderIdentity, fragments, indexPage, matchPages, readVersions, vectorNamespace } from "../src/semantic.js";

it("задає ім’я для кешу PyTorch навіть у мінімальному середовищі Windows", () => {
    expect(encoderIdentity({})).toEqual({USERNAME:"wikirazom"});
    expect(encoderIdentity({USERNAME:"qa", EXTRA:"ignored"})).toEqual({USERNAME:"qa"});
});

let db: Db;
const page = { id: "long", title: "Правила", version: 3, body: "🎯зміст ".repeat(340) + "завершення процедури" };
beforeAll(async () => {
    db = await openDb({pgliteDir:"memory"});
    await db.query("INSERT INTO spaces(id,key,name) VALUES ('s','docs','Документи')");
    await db.query("INSERT INTO pages(id,title,space_id,content_md,version) VALUES ($1,$2,'s',$3,$4)",
        [page.id, page.title, page.body, page.version]);
}, 30000);
afterAll(async () => { await db?.close(); });

it("розрізняє місця відновлення однієї копії без залежності від користувача PostgreSQL", async () => {
    const address = (name: string) => vectorNamespace({ DATABASE_URL: "postgresql://localhost/" + name });
    expect(address("main")).toBe(vectorNamespace({ DATABASE_URL: "postgresql://test@localhost:5432/main" }));
    expect(await collectionName(db, address("main"))).not.toBe(await collectionName(db, address("clone")));
    expect(vectorNamespace({ PGLITE_DIR: "./copy" })).not.toBe(vectorNamespace({ PGLITE_DIR: "./original" }));
});

it("ізолює колекції різних баз на одному порту та зберігає назву при повторному читанні", async () => {
    const first = await collectionName(db);
    expect(await collectionName(db, "x".repeat(64))).toMatch(/^wm2_[a-zA-Z0-9_-]{22}$/);
    expect(await collectionName(db)).toBe(first);
    expect(await collectionName(db, "restored")).not.toBe(first);
    await db.query("DELETE FROM settings WHERE key='semantic.instanceId'");
    expect(await collectionName(db)).not.toBe(first);
    await expect(collectionName(db, "../bad")).rejects.toThrow();
});

it("індексує завершення документа, повертає відповідний уривок і перевіряє версію та права", async () => {
    const encode = vi.fn(async (texts: string[]) => texts.map(() => [1]));
    const points: {payload:{pageId:string;version:number;start:number;total:number}}[] = [];
    const request = vi.fn(async (path: string, _method: string, body: any) => {
        if (path.startsWith("/points?")) points.push(...body.points);
    });
    expect(await indexPage(page, {encode}, request, () => false)).toBe(true);
    expect(encode.mock.calls.every(([texts]) => texts.length <= 16)).toBe(true);
    expect(encode.mock.calls.at(-1)![0].at(-1)).toContain("завершення процедури");
    expect(points).toHaveLength(fragments(page).length);
    expect(request.mock.calls[0][2].filter.must[0].match.value).toBe(page.id);
    const payload = points.at(-1)!.payload;
    const match = {score: 0.9, payload};
    const visible = async () => [page.id];
    const hits = await matchPages(db, [match], "s", visible);
    expect(hits[0].snippet).toContain("завершення процедури");
    expect(await matchPages(db, [match], "s", async () => [])).toEqual([]);
    expect(await matchPages(db, [match], "other", visible)).toEqual([]);
    expect(await matchPages(db, [{...match, payload: {...payload,version:2}}], "s", visible)).toEqual([]);
    expect((await readVersions(async () => ({points}), () => false)).get(page.id)).toBe(3);
    points.pop();
    expect((await readVersions(async () => ({points}), () => false)).get(page.id)).toBe(-1);
});

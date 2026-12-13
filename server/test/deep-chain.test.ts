/**
 * Deep parent chains (1500 levels) and the recursion limits that guard them: permission resolution (computeLevels),
 * breadcrumbs, the ancestor walk used by movePage (isAncestorOrSelf, cap 1000), export paths, and parent cycles.
 * The chains are inserted with SQL, parent first, the way createPage would build them. Wall-clock budgets for the same
 * calls are in perf-deep-chain.test.ts; fixtures come from test/helpers/chain-fixture.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "../src/db.js";
import { computeLevels, loadPrincipals } from "../src/permissions.js";
import type { Level } from "../src/types.js";
import { type ChainWorld, chain, DEPTH, denyOnRootCase, insertRows, newSpace, openChainWorld } from "./helpers/chain-fixture.js";

const LONG = { timeout: 240_000 };

let w: ChainWorld;

beforeAll(async () => {
    w = await openChainWorld();
}, 120_000);

afterAll(async () => {
    await w?.db.close();
});

describe("permission resolution along a 1500-level chain", () => {
    it("computeLevels: an explicit deny on the root hides every page below it, whatever order the rows come in", LONG, async () => {
        // Leaf first: the walk up from the leaf meets the depth limit (1000) before it reaches the root's deny.
        const { pages, grants, spaceId } = denyOnRootCase(w.reader, DEPTH);
        const principals = await loadPrincipals(w.db, w.reader);
        const value = computeLevels(w.reader, pages, grants, principals, spaceId);
        const visible = [...value.values()].filter((l) => l !== "none").length;
        expect(visible, `${visible} of ${DEPTH} pages below an explicit deny are readable (the root's "none" is not reached past depth 1000)`).toBe(0);
    });

    it("control: the same deny on a 900-level chain hides everything (the cutoff is the only cause)", LONG, async () => {
        const { pages, grants, spaceId } = denyOnRootCase(w.reader, 900);
        const value = computeLevels(w.reader, pages, grants, await loadPrincipals(w.db, w.reader), spaceId);
        expect([...value.values()].filter((l) => l !== "none").length).toBe(0);
    });

    it("service read: the deny on the root holds for a leaf 1500 levels down (rows scanned leaf first)", LONG, async () => {
        // Rows are written leaf first (parents are linked afterwards, as the foreign key allows). The space scan then
        // resolves the leaf before its ancestors, and the walk up from it stops at the depth limit.
        const spaceId = await newSpace(w);
        const ids: string[] = Array.from({ length: DEPTH }, () => newId());
        await insertRows(w.db, "pages", ["id", "space_id", "title", "content_md"], [...ids].reverse().map((id, i) => [id, spaceId, `Глибока ${DEPTH - 1 - i}`, "x"]));
        for (let i = DEPTH - 1; i >= 1; i--) await w.db.query("UPDATE pages SET parent_id = $2 WHERE id = $1", [ids[i], ids[i - 1]]);
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'edit')", [newId(), spaceId, w.readerId]);
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'page', $2, 'user', $3, 'none')", [newId(), ids[0], w.readerId]);
        let leakedLevel: Level | "denied" = "denied";
        try {
            leakedLevel = (await w.svc.getPage(w.reader, ids[DEPTH - 1])).level;
        } catch {
            leakedLevel = "denied";
        }
        expect(leakedLevel, `leaf readable as ${leakedLevel} despite an explicit deny on its root`).toBe("denied");
    });
});

describe("long chains: reads, breadcrumbs and writes", () => {
    it("getPage of the leaf of a 1500-level chain: breadcrumbs complete", LONG, async () => {
        const spaceId = await newSpace(w);
        const ids = await chain(w.db, spaceId, DEPTH, "Крок");
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const value = await w.svc.getPage(w.reader, ids[DEPTH - 1]);
        expect(value.breadcrumbs.length).toBe(DEPTH - 1);
    });

    it("movePage: moving the root below its own leaf is refused (cycle), within the depth cap", LONG, async () => {
        const spaceId = await newSpace(w);
        const ids = await chain(w.db, spaceId, DEPTH, "Цикл");
        const outcome = await w.svc.movePage(w.admin, ids[0], { parentId: ids[DEPTH - 1] }).then(
            () => "moved",
            (err: { status?: number }) => err.status,
        );
        expect(outcome, "a cycle must be refused with 400").toBe(400);
    });

    it("movePage: a shallow page may move under a page at depth 1200 (no false refusal)", LONG, async () => {
        const spaceId = await newSpace(w);
        const ids = await chain(w.db, spaceId, 1200, "Глибина");
        const other = newId();
        await insertRows(w.db, "pages", ["id", "space_id", "title", "content_md"], [[other, spaceId, "Звичайна", "x"]]);
        // isAncestorOrSelf walks at most 1000 steps and refuses when the walk is cut short (fail closed).
        const outcome = await w.svc.movePage(w.admin, other, { parentId: ids[1199] }).then(() => "moved", (err: { status?: number; message?: string }) => `${err.status}: ${err.message}`);
        expect(outcome, "a legal move below a deep page is refused by the depth cap").toBe("moved");
    });

    it("exportSpace of a 1500-level chain: one file per page, and path text stays bounded", LONG, async () => {
        const spaceId = await newSpace(w);
        await chain(w.db, spaceId, DEPTH, "Р");
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const value = await w.svc.exportSpace(w.reader, spaceId);
        const pathChars = value.reduce((sum, f) => sum + f.path.length, 0);
        const bodyChars = value.reduce((sum, f) => sum + f.contentMd.length, 0);
        expect(value.length).toBe(DEPTH);
        // Each file path repeats every ancestor title: total path text grows with depth squared.
        expect(pathChars, `export paths total ${pathChars} chars for ${bodyChars} chars of page text`).toBeLessThan(2_000_000);
    });

    it("a parent cycle in the data does not hang reads or the ancestor walk", LONG, async () => {
        const spaceId = await newSpace(w);
        const a = newId();
        const b = newId();
        await insertRows(w.db, "pages", ["id", "space_id", "parent_id", "title", "content_md"], [
            [a, spaceId, b, "Петля А", "x"],
            [b, spaceId, a, "Петля Б", "x"],
        ]);
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const value = await w.svc.getPage(w.reader, a);
        expect(value.id).toBe(a);
        const tree = await w.svc.getTree(w.reader, spaceId);
        expect(tree.length).toBe(2);
    });
});

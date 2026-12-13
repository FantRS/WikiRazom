/**
 * Wall-clock budgets on deep parent chains (1500 levels): permission resolution (computeLevels), breadcrumbs, the ancestor
 * walk used by movePage, export, and parent cycles. The results of the same calls are checked in deep-chain.test.ts.
 * Fixtures come from test/helpers/chain-fixture.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeLevels, loadPrincipals } from "../src/permissions.js";
import { newId } from "../src/db.js";
import { type ChainWorld, chain, DEPTH, denyOnRootCase, insertRows, newSpace, openChainWorld, timed } from "./helpers/chain-fixture.js";

const LONG = { timeout: 240_000 };

let w: ChainWorld;

beforeAll(async () => {
    w = await openChainWorld();
}, 120_000);

afterAll(async () => {
    await w?.db.close();
});

describe("permission resolution along a 1500-level chain", () => {
    it("computeLevels on a 1500-level chain under 500 ms", LONG, async () => {
        const { pages, grants, spaceId } = denyOnRootCase(w.reader, DEPTH);
        const principals = await loadPrincipals(w.db, w.reader);
        const { ms } = await timed(async () => computeLevels(w.reader, pages, grants, principals, spaceId));
        expect(ms, `computeLevels on a 1500-level chain took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });
});

describe("long chains: reads, breadcrumbs and writes", () => {
    it("getPage of the leaf of a 1500-level chain under 500 ms", LONG, async () => {
        const spaceId = await newSpace(w);
        const ids = await chain(w.db, spaceId, DEPTH, "Крок");
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const { ms } = await timed(() => w.svc.getPage(w.reader, ids[DEPTH - 1]));
        expect(ms, `getPage of a 1500-level leaf took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });

    it("movePage: refusing a cycle takes under 1 s", LONG, async () => {
        const spaceId = await newSpace(w);
        const ids = await chain(w.db, spaceId, DEPTH, "Цикл");
        const { ms } = await timed(() =>
            w.svc.movePage(w.admin, ids[0], { parentId: ids[DEPTH - 1] }).then(
                () => "moved",
                (err: { status?: number }) => err.status,
            ),
        );
        expect(ms, `refused cycle check took ${ms.toFixed(0)} ms`).toBeLessThan(1000);
    });

    it("exportSpace of a 1500-level chain under 3 s", LONG, async () => {
        const spaceId = await newSpace(w);
        await chain(w.db, spaceId, DEPTH, "Р");
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const { ms } = await timed(() => w.svc.exportSpace(w.reader, spaceId));
        expect(ms, `exportSpace of a 1500-level chain took ${ms.toFixed(0)} ms`).toBeLessThan(3000);
    });

    it("getPage on a parent cycle under 500 ms", LONG, async () => {
        const spaceId = await newSpace(w);
        const a = newId();
        const b = newId();
        await insertRows(w.db, "pages", ["id", "space_id", "parent_id", "title", "content_md"], [
            [a, spaceId, b, "Петля А", "x"],
            [b, spaceId, a, "Петля Б", "x"],
        ]);
        await w.db.query("INSERT INTO grants (id, resource_type, resource_id, principal_type, principal_id, level) VALUES ($1, 'space', $2, 'user', $3, 'read')", [newId(), spaceId, w.readerId]);
        const { ms } = await timed(() => w.svc.getPage(w.reader, a));
        expect(ms, `getPage on a parent cycle took ${ms.toFixed(0)} ms`).toBeLessThan(500);
    });
});

/**
 * Wall-clock budgets for the service layer on large spaces (2000 pages, depths up to 50, some pages granted to a group).
 * scale-volume.test.ts makes the same calls in the same order and checks their query counts and payload sizes. Fixtures
 * and the metering wrapper come from test/helpers/scale-fixture.ts. Warm-up reads stay in place, so each budget is
 * measured in the same cache state as before.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "../src/db.js";
import { spaceAccessMap } from "../src/permissions.js";
import {
    addComments,
    addGroups,
    insertRows,
    measure,
    meter,
    openScaleWorld,
    type ScaleWorld,
    seedCrowdedMoveSpace,
    timed,
    uid,
} from "./helpers/scale-fixture.js";

const LONG = { timeout: 180_000 };

let w: ScaleWorld;

beforeAll(async () => {
    w = await openScaleWorld();
}, 300_000);

afterAll(async () => {
    await w?.base.close();
});

describe("A. 2000-page space: time stays bounded", () => {
    it("getTree of 2000 pages under 1 s", LONG, async () => {
        // Steady state: each space is read once before it is measured, so the access cache for the current version is warm.
        await w.readerSvc.getTree(w.reader, w.small.spaceId);
        await w.readerSvc.getTree(w.reader, w.big.spaceId);
        await measure(w.rMeter, () => w.readerSvc.getTree(w.reader, w.small.spaceId));
        const bg = await measure(w.rMeter, () => w.readerSvc.getTree(w.reader, w.big.spaceId));
        expect(bg.ms, `getTree of 2000 pages took ${bg.ms.toFixed(0)} ms`).toBeLessThan(1000);
    });

    it("getPage of a granted page under 300 ms", LONG, async () => {
        await measure(w.rMeter, () => w.readerSvc.getPage(w.reader, w.small.grantedRoots[0]));
        const bg = await measure(w.rMeter, () => w.readerSvc.getPage(w.reader, w.big.grantedRoots[0]));
        expect(bg.ms, `getPage took ${bg.ms.toFixed(0)} ms`).toBeLessThan(300);
    });

    it("getPage of a page at depth 49 (admin) under 300 ms", LONG, async () => {
        await measure(w.aMeter, () => w.adminSvc.getPage(w.admin, w.small.deepestId));
        const bg = await measure(w.aMeter, () => w.adminSvc.getPage(w.admin, w.big.deepestId));
        expect(bg.ms, `getPage of a depth-49 page took ${bg.ms.toFixed(0)} ms`).toBeLessThan(300);
    });

    it("listSpaces under 1.5 s", LONG, async () => {
        const res = await measure(w.rMeter, () => w.readerSvc.listSpaces(w.reader));
        expect(res.ms, `listSpaces took ${res.ms.toFixed(0)} ms`).toBeLessThan(1500);
    });

    it("exportSpace of 2000 pages under 3 s", LONG, async () => {
        await measure(w.rMeter, () => w.readerSvc.exportSpace(w.reader, w.small.spaceId));
        const bg = await measure(w.rMeter, () => w.readerSvc.exportSpace(w.reader, w.big.spaceId));
        expect(bg.ms, `exportSpace of 2000 pages took ${bg.ms.toFixed(0)} ms`).toBeLessThan(3000);
    });

    it("listStale (400 overdue pages in the big space) under 1 s", LONG, async () => {
        await measure(w.rMeter, () => w.readerSvc.listStale(w.reader, { spaceId: w.small.spaceId, limit: 50 }));
        const bg = await measure(w.rMeter, () => w.readerSvc.listStale(w.reader, { spaceId: w.big.spaceId, limit: 50 }));
        expect(bg.ms, `listStale took ${bg.ms.toFixed(0)} ms`).toBeLessThan(1000);
    });

    it("search for a term found in thousands of pages under 1.5 s", LONG, async () => {
        const res = await measure(w.rMeter, () => w.readerSvc.search(w.reader, "навантаження", { limit: 20 }));
        expect(res.ms, `search took ${res.ms.toFixed(0)} ms`).toBeLessThan(1500);
    });

    it("search over 2000 matches the reader cannot see under 1.5 s", LONG, async () => {
        const res = await measure(w.rMeter, () => w.readerSvc.search(w.reader, "прихованийтермін", { limit: 20 }));
        expect(res.ms, `search over 2000 hidden matches took ${res.ms.toFixed(0)} ms`).toBeLessThan(1500);
    });

    it("spaceAccessMap on 2000 pages with grants: under 300 ms", LONG, async () => {
        const { db } = meter(w.base);
        const { ms } = await timed(() => spaceAccessMap(db, w.reader, w.big.spaceId));
        expect(ms, `spaceAccessMap took ${ms.toFixed(0)} ms`).toBeLessThan(300);
    });

    it("admin getTree over the big space under 1 s", LONG, async () => {
        const a = await measure(w.aMeter, () => w.adminSvc.getTree(w.admin, w.big.spaceId));
        expect(a.ms, `admin getTree took ${a.ms.toFixed(0)} ms`).toBeLessThan(1000);
    });
});

describe("B. N+1 lookups: time stays bounded", () => {
    it("listComments: one page of 200 out of 1000 comments by 1000 distinct authors under 1.5 s", LONG, async () => {
        const pageId = w.big.ids[0];
        await addComments(w.base, pageId, 1000);
        const res = await measure(w.aMeter, () => w.adminSvc.listComments(w.admin, pageId, { limit: 200 }));
        expect(res.ms, `listComments took ${res.ms.toFixed(0)} ms`).toBeLessThan(1500);
    });

    it("listGroups: 300 groups with 5 members each under 1.5 s", LONG, async () => {
        await addGroups(w.base, 300, 5);
        const res = await measure(w.aMeter, () => w.adminSvc.listGroups(w.admin));
        expect(res.ms, `listGroups took ${res.ms.toFixed(0)} ms`).toBeLessThan(1500);
    });
});

describe("C. tree writes on a crowded space: time stays bounded", () => {
    it("movePage with 300 principals granted on the space under 2 s", { timeout: 240_000 }, async () => {
        const { movable, target } = await seedCrowdedMoveSpace(w.base, w.adminId);
        const res = await measure(w.aMeter, () => w.adminSvc.movePage(w.admin, movable, { parentId: target }));
        expect(res.ms, `movePage took ${res.ms.toFixed(0)} ms`).toBeLessThan(2000);
    });

    it("deletePage of a page with 2000 direct children under 2 s", LONG, async () => {
        const sp = newId();
        await w.base.query("INSERT INTO spaces (id, key, name, created_by) VALUES ($1, $2, 'Широка', $3)", [sp, uid("WD"), w.adminId]);
        const root = newId();
        await insertRows(w.base, "pages", ["id", "space_id", "title", "content_md"], [[root, sp, "Корінь", ""]]);
        const kids: unknown[][] = [];
        for (let i = 0; i < 2000; i++) kids.push([newId(), sp, root, `Дитина ${i}`, "x"]);
        await insertRows(w.base, "pages", ["id", "space_id", "parent_id", "title", "content_md"], kids);
        const res = await measure(w.aMeter, () => w.adminSvc.deletePage(w.admin, root));
        expect(res.ms, `deletePage of 2001 pages took ${res.ms.toFixed(0)} ms`).toBeLessThan(2000);
    });
});

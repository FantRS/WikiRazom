import { describe, expect, it } from "vitest";
import { resolveDataUpdate } from "../../web/src/asyncData.js";
import { type Loaded, type Row, resolve, withGrant, withKeyBusy } from "../../web/src/components/admin/agentAccessModel.js";
import type { GrantDto } from "../../web/src/api.js";

const SPACE_KEY = "space:s1";
const PAGE_ONE = "page:p1";
const PAGE_TWO = "page:p2";

const rows: Row[] = [
    { key: SPACE_KEY, kind: "space", id: "s1", spaceId: "s1", spaceName: "Простір", title: "Простір", depth: 0, parentKey: null },
    { key: PAGE_ONE, kind: "page", id: "p1", spaceId: "s1", spaceName: "Простір", title: "Сторінка 1", depth: 1, parentKey: SPACE_KEY },
    { key: PAGE_TWO, kind: "page", id: "p2", spaceId: "s1", spaceName: "Простір", title: "Сторінка 2", depth: 2, parentKey: PAGE_ONE },
];

const grant = (resourceType: "space" | "page", resourceId: string, level: GrantDto["level"]): GrantDto => ({
    id: `g-${resourceType}-${resourceId}`,
    resourceType,
    resourceId,
    principalType: "agent",
    principalId: "a1",
    principalName: "Агент",
    level,
});

const start = (grants: Record<string, GrantDto> = {}): Loaded => ({ spaces: [], rows, grants });

describe("withGrant", () => {
    it("sets a grant on one row and keeps the grants on the others", () => {
        const before = start({ [SPACE_KEY]: grant("space", "s1", "read") });
        const after = withGrant(before, PAGE_ONE, grant("page", "p1", "edit"));
        expect(Object.keys(after.grants).sort()).toEqual([PAGE_ONE, SPACE_KEY].sort());
        expect(after.grants[SPACE_KEY]).toEqual(grant("space", "s1", "read"));
    });

    it("does not mutate the loaded value it was given", () => {
        const before = start({ [SPACE_KEY]: grant("space", "s1", "read") });
        withGrant(before, PAGE_ONE, grant("page", "p1", "edit"));
        expect(before.grants).toEqual({ [SPACE_KEY]: grant("space", "s1", "read") });
    });

    it("removes the grant on a row when given null", () => {
        const before = start({ [SPACE_KEY]: grant("space", "s1", "read"), [PAGE_ONE]: grant("page", "p1", "edit") });
        const after = withGrant(before, PAGE_ONE, null);
        expect(after.grants).toEqual({ [SPACE_KEY]: grant("space", "s1", "read") });
    });
});

describe("two grant changes on different rows, applied as updaters", () => {
    // The drawer sends each response as an updater on the latest access, so the order responses land in does not matter.
    const apply = (state: Loaded, key: string, value: GrantDto): Loaded =>
        resolveDataUpdate(state, (latest: Loaded) => withGrant(latest, key, value)) ?? state;

    it("keeps both changes when the page response lands first", () => {
        let state = start();
        state = apply(state, PAGE_ONE, grant("page", "p1", "edit"));
        state = apply(state, SPACE_KEY, grant("space", "s1", "read"));
        expect(state.grants).toEqual({ [PAGE_ONE]: grant("page", "p1", "edit"), [SPACE_KEY]: grant("space", "s1", "read") });
    });

    it("keeps both changes when the space response lands first", () => {
        let state = start();
        state = apply(state, SPACE_KEY, grant("space", "s1", "read"));
        state = apply(state, PAGE_ONE, grant("page", "p1", "edit"));
        expect(state.grants).toEqual({ [PAGE_ONE]: grant("page", "p1", "edit"), [SPACE_KEY]: grant("space", "s1", "read") });
    });

    it("shows the page as its own explicit edit, not as inherited read, after both land", () => {
        let state = start();
        state = apply(state, PAGE_ONE, grant("page", "p1", "edit"));
        state = apply(state, SPACE_KEY, grant("space", "s1", "read"));
        const resolved = resolve(state.rows, state.grants);
        expect(resolved.get(PAGE_ONE)).toMatchObject({ level: "edit", explicitLevel: "edit", sourceKey: PAGE_ONE });
        expect(resolved.get(SPACE_KEY)).toMatchObject({ level: "read", explicitLevel: "read", sourceKey: SPACE_KEY });
    });
});

describe("withKeyBusy", () => {
    it("tracks each row separately, so finishing one request leaves the others busy", () => {
        let busy: ReadonlySet<string> = new Set();
        busy = withKeyBusy(busy, PAGE_ONE, true);
        busy = withKeyBusy(busy, SPACE_KEY, true);
        busy = withKeyBusy(busy, PAGE_ONE, false);
        expect(busy.has(PAGE_ONE)).toBe(false);
        expect(busy.has(SPACE_KEY)).toBe(true);
    });

    it("returns the same set when nothing changes", () => {
        const busy: ReadonlySet<string> = new Set([PAGE_ONE]);
        expect(withKeyBusy(busy, PAGE_ONE, true)).toBe(busy);
        expect(withKeyBusy(busy, PAGE_TWO, false)).toBe(busy);
    });
});

describe("resolve", () => {
    it("gives an inherited row its nearest explicit ancestor's level and no grant id", () => {
        const grants = { [SPACE_KEY]: grant("space", "s1", "comment") };
        const resolved = resolve(rows, grants);
        expect(resolved.get(PAGE_TWO)).toMatchObject({ level: "comment", explicitLevel: undefined, explicitGrantId: undefined, sourceKey: SPACE_KEY });
    });

    it("carries the id of the agent's own grant so it can be removed", () => {
        const grants = { [PAGE_ONE]: grant("page", "p1", "edit") };
        const resolved = resolve(rows, grants);
        expect(resolved.get(PAGE_ONE)).toMatchObject({ level: "edit", explicitGrantId: "g-page-p1", sourceKey: PAGE_ONE });
    });

    it("denies by default when nothing above a row is granted", () => {
        const resolved = resolve(rows, {});
        expect(resolved.get(PAGE_TWO)).toMatchObject({ level: "none", explicitLevel: undefined, sourceKey: null });
    });
});

/**
 * Confluence permissions as WikiRazom grants (src/import/confluence/permissions.ts): space permission levels, how one
 * node's grants decide a user's level, and the contexts a page holds and passes down for view and edit restrictions.
 */
import { describe, expect, it } from "vitest";
import { ConfluenceDirectory } from "../src/import/confluence/directory.js";
import { directoryExport, HASH, signatureRecord } from "./helpers/confluence-directory.js";
import { parseSignatureBlock, signedAt } from "../src/import/confluence/signatures.js";
import { type Context, EVERYONE, groupPrincipal, levelIn, pageContexts, principalOf, sameContext, spacePermissionLevel, userPrincipal } from "../src/import/confluence/permissions.js";
import type { Level } from "../src/types.js";

const groups: Record<string, string[]> = { ann: ["sales"], bob: [], eve: ["sales", "blocked"] };
const groupsOf = (id: string): string[] => [...(groups[id] ?? []), "everyone"];
const ctx = (entries: [string, Level][]): Context => new Map(entries);
const levels = (c: Context) => Object.fromEntries(["ann", "bob", "eve", "zed"].map((id) => [id, levelIn(c, id, groupsOf(id)) ?? "-"]));

describe("Confluence permission mapping", () => {
    it("maps the space permissions that have a counterpart and ignores the rest", () => {
        expect(["VIEWSPACE", "COMMENT", "EDITSPACE", "SETSPACEPERMISSIONS", "EXPORTSPACE", "removepage"].map(spacePermissionLevel)).toEqual(["read", "comment", "edit", "admin", undefined, undefined]);
    });

    it("reads one node like the permission engine: own grant, then a group deny, then the best group grant", () => {
        const node = ctx([[EVERYONE, "read"], [groupPrincipal("sales"), "edit"], [groupPrincipal("blocked"), "none"], [userPrincipal("bob"), "comment"]]);
        expect(levels(node)).toEqual({ ann: "edit", bob: "comment", eve: "none", zed: "read" });
        expect(levelIn(ctx([[groupPrincipal("sales"), "edit"]]), "bob", groupsOf("bob"))).toBeUndefined();
        expect(principalOf(userPrincipal("u1"))).toEqual({ principalType: "user", principalId: "u1" });
    });

    const space = ctx([[EVERYONE, "read"], [groupPrincipal("sales"), "edit"]]);

    it("closes a view-restricted page to everyone but the listed people, at the level they had, never more", () => {
        const page = pageContexts(space, { read: { users: ["ann", "bob"], everyone: false } }, groupsOf);
        expect(levels(page.own)).toEqual({ ann: "edit", bob: "read", eve: "none", zed: "none" });
        expect(page.inherited).toBe(page.own);
        const nobody = pageContexts(ctx([[groupPrincipal("sales"), "edit"]]), { read: { users: ["bob"], everyone: false } }, groupsOf);
        expect(levels(nobody.own).bob).toBe("none");
    });

    it("leaves people out of an edit restriction reading and commenting, and does not pass it to children", () => {
        const page = pageContexts(space, { update: { users: ["ann"], everyone: false } }, groupsOf);
        expect(levels(page.own)).toEqual({ ann: "edit", bob: "read", eve: "comment", zed: "read" });
        expect(sameContext(page.inherited, space)).toBe(true);
    });

    it("narrows nested view restrictions and combines a view and an edit restriction on one page", () => {
        const outer = pageContexts(space, { read: { users: ["ann", "eve"], everyone: false } }, groupsOf);
        const inner = pageContexts(outer.inherited, { read: { users: ["eve", "bob"], everyone: false }, update: { users: ["bob"], everyone: false } }, groupsOf);
        expect(levels(inner.inherited)).toEqual({ ann: "none", bob: "none", eve: "edit", zed: "none" });
        expect(levels(inner.own)).toEqual({ ann: "none", bob: "none", eve: "comment", zed: "none" });
    });

    it("treats a restriction to all users as none", () => {
        const page = pageContexts(space, { read: { users: [], everyone: true }, update: { users: [], everyone: true } }, groupsOf);
        expect(page.own).toBe(space);
    });
});

describe("Confluence directory export", () => {
    const directory = ConfluenceDirectory.parse(
        directoryExport(
            [
                ["ann", "Ann@Test.local", { credential: "{SSHA}old", lastLogin: "2026-01-01T00:00:00" }],
                ["ann2", "ann@test.local", { lastLogin: "2026-06-01T00:00:00" }],
                ["bob", "bob@test.local", { active: "F" }],
                ["carl", "carl@test.local"],
                ["dan", "dan@test.local"],
                ["eve", "eve@test.local"],
                ["nomail", null],
            ],
            [
                ["confluence-users", "ann"],
                ["confluence-users", "ann2"],
                ["confluence-users", "bob"],
                ["confluence-users", "dan"],
                ["confluence-administrators", "dan"],
                ["Writers", "ann2"],
                ["Writers", "dan"],
            ],
            [
                [null, "USECONFLUENCE", "confluence-users", null],
                [null, "ADMINISTRATECONFLUENCE", "confluence-administrators", null],
                [null, "SYSTEMADMINISTRATOR", null, "eve"],
                ["DOC", "VIEWSPACE", "confluence-users", null],
                ["DOC", "VIEWSPACE", null, null],
                ["DOC", "EDITSPACE", null, "dan"],
            ],
        ),
    );

    it("makes one person of the accounts sharing an email, with the password and name of the one used last", () => {
        expect(directory.people.find((p) => p.email === "ann@test.local")).toEqual({ email: "ann@test.local", name: "ANN2", passwordHash: HASH, admin: false, disabled: false });
        expect(directory.merged).toEqual(["ann@test.local"]);
        expect(directory.skipped).toEqual(["nomail"]);
    });

    it("gives admin rights through a group or directly, and disables who could not sign in", () => {
        const flags = Object.fromEntries(directory.people.map((p) => [p.email.split("@")[0], [p.admin, p.disabled]]));
        expect(flags).toEqual({ ann: [false, false], bob: [false, true], carl: [false, true], dan: [true, false], eve: [true, false] });
    });

    it("reads a Digital Signature record, raw line breaks in its text included", () => {
        const value = signatureRecord({ pageId: 42, title: "Старий заголовок", body: "Завірено\nревізію 3", signatures: { ann: "2024-07-18T15:33:22EEST" }, missingSignatures: ["bob"], notify: [] });
        expect(parseSignatureBlock(value.replace("\\n", "\n"))).toEqual({ pageId: "42", statement: "Завірено ревізію 3", signatures: [["ann", "2024-07-18T15:33:22EEST"]], missing: ["bob"] });
        expect(parseSignatureBlock(signatureRecord({ pageId: "7", title: "Лише заголовок" })).statement).toBe("Лише заголовок");
    });

    it("reads signing times in UTC, with an offset, or as the server's wall clock across daylight saving", () => {
        const kyiv = (raw: string) => signedAt(raw, "Europe/Kyiv");
        expect(kyiv("2023-11-27T11:49:35GMT")).toBe("2023-11-27T11:49:35.000Z");
        expect(kyiv("2026-12-22T15:44:52EET")).toBe("2026-12-22T13:44:52.000Z");
        expect(kyiv("2024-07-18T15:33:22EEST")).toBe("2024-07-18T12:33:22.000Z");
        expect(kyiv("2024-03-31T02:30:00EET")).toBe("2024-03-31T00:30:00.000Z");
        expect(kyiv("2024-07-18T15:33:22+0300")).toBe("2024-07-18T12:33:22.000Z");
        expect(kyiv("2024-07-18T15:33:22-05:30")).toBe("2024-07-18T21:03:22.000Z");
        expect(kyiv("2024-07-18T15:33:22")).toBe("2024-07-18T12:33:22.000Z");
        expect(signedAt("2024-07-18T15:33:22EDT", "America/New_York")).toBe("2024-07-18T19:33:22.000Z");
        expect(() => kyiv("вчора")).toThrow();
    });

    it("carries no admin rights over from an account nobody can sign in with any more", () => {
        const twice = ConfluenceDirectory.parse(
            directoryExport(
                [
                    ["old-bob", "bob@test.local", { active: "F", lastLogin: "2020-01-01T00:00:00" }],
                    ["bob", "bob@test.local"],
                ],
                [["confluence-administrators", "old-bob"]],
                [[null, "ADMINISTRATECONFLUENCE", "confluence-administrators", null]],
            ),
        );
        expect(twice.people).toEqual([{ email: "bob@test.local", name: "BOB", passwordHash: HASH, admin: false, disabled: false }]);
    });

    it("leaves the password out when its hash is of a kind the wiki cannot check", () => {
        const only = ConfluenceDirectory.parse(directoryExport([["old", "old@test.local", { credential: "{SSHA}old" }]], [], []));
        expect(only.people).toEqual([{ email: "old@test.local", name: "OLD", passwordHash: undefined, admin: false, disabled: false }]);
    });

    it("finds emails by user name or key in any case, group members, and space permissions as JSON-RPC gives them", () => {
        expect([directory.emailOf("ANN2"), directory.emailOf("key-ann"), directory.emailOf("nomail")]).toEqual(["ann@test.local", "ann@test.local", undefined]);
        expect(directory.members("writers")).toEqual([
            { username: "ann2", email: "ann@test.local" },
            { username: "dan", email: "dan@test.local" },
        ]);
        expect(directory.spacePermissions("DOC")).toEqual([
            { type: "VIEWSPACE", spacePermissions: [{ type: "VIEWSPACE", groupName: "confluence-users", userName: undefined }, { type: "VIEWSPACE", groupName: undefined, userName: undefined }] },
            { type: "EDITSPACE", spacePermissions: [{ type: "EDITSPACE", groupName: undefined, userName: "dan" }] },
        ]);
        expect(directory.spacePermissions("NONE")).toEqual([]);
    });

    it("names the line it cannot read", () => {
        expect(() => ConfluenceDirectory.parse('{"kind":"member","group":"g","username":"u"}\n{"kind":"user","username":"x"}')).toThrow("Рядок 2");
    });
});

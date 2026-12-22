/**
 * Confluence permissions as WikiRazom grants (docs/import-confluence.md, "Permissions"). Pure: people and groups are
 * already WikiRazom ids. A context is the set of grants one node holds, keyed "user:<id>" or "group:<id>", and is read
 * the way the permission engine reads a node (server/src/permissions.ts): a user's own grant wins, then a deny of any of
 * their groups, then the best of their groups' grants. The engine takes each page's access from the nearest node that
 * holds a grant matching the person, so a context written on a page replaces the one above it for its whole subtree.
 */
import { type Level, maxLevel, minLevel } from "../../types.js";

export type Context = ReadonlyMap<string, Level>;

export const userPrincipal = (id: string): string => `user:${id}`;
export const groupPrincipal = (id: string): string => `group:${id}`;
/** The built-in group every user belongs to. */
export const EVERYONE = groupPrincipal("everyone");

/** Confluence space permissions with a WikiRazom counterpart; export, delete, attach and the like have none. */
const SPACE_LEVELS: Readonly<Record<string, Level>> = { VIEWSPACE: "read", COMMENT: "comment", EDITSPACE: "edit", SETSPACEPERMISSIONS: "admin" };

export const spacePermissionLevel = (permission: string): Level | undefined => SPACE_LEVELS[permission.toUpperCase()];

/** The level a user gets from one node's grants, or undefined when none of them matches the user. */
export function levelIn(context: Context, userId: string, groups: Iterable<string>): Level | undefined {
    const own = context.get(userPrincipal(userId));
    if (own) return own;
    let best: Level | undefined;
    let denied = false;
    for (const group of groups) {
        const level = context.get(groupPrincipal(group));
        if (!level) continue;
        denied ||= level === "none";
        best = best ? maxLevel(best, level) : level;
    }
    return denied ? "none" : best;
}

/** The people a restriction lets through, or everybody when it names a group of all users (no restriction then). */
export interface Restriction {
    users: readonly string[];
    everyone: boolean;
}

export interface PageRestrictions {
    read?: Restriction;
    update?: Restriction;
}

/**
 * What a page holds (`own`) and what its children start from (`inherited`). A view restriction is inherited in
 * Confluence and narrows everything below; an edit restriction applies to the page alone.
 */
export interface PageContexts {
    own: Context;
    inherited: Context;
}

/** People an edit restriction leaves out still read and comment, as in Confluence. */
const LEFT_OUT: Level = "comment";

export function pageContexts(parent: Context, restrictions: PageRestrictions, groupsOf: (userId: string) => Iterable<string>): PageContexts {
    const active = (r?: Restriction): Restriction | undefined => (r && !r.everyone ? r : undefined);
    const read = active(restrictions.read);
    const update = active(restrictions.update);
    const listed = (context: Context, users: readonly string[]): [string, Level][] =>
        users.flatMap((id): [string, Level][] => {
            const level = levelIn(context, id, groupsOf(id));
            return level && level !== "none" ? [[userPrincipal(id), level]] : [];
        });
    // Only listed people who could already see the page keep it, at the level they had: a restriction never adds rights.
    const inherited: Context = read ? new Map([[EVERYONE, "none"], ...listed(parent, read.users)]) : parent;
    const own: Context = update
        ? new Map([...[...inherited].map(([key, level]): [string, Level] => [key, minLevel(level, LEFT_OUT)]), ...listed(inherited, update.users)])
        : inherited;
    return { own, inherited };
}

/** A principal key as the grant's principal. */
export function principalOf(key: string): { principalType: "user" | "group"; principalId: string } {
    const at = key.indexOf(":");
    return { principalType: key.slice(0, at) as "user" | "group", principalId: key.slice(at + 1) };
}

export const sameContext = (a: Context, b: Context): boolean => a.size === b.size && [...a].every(([key, level]) => b.get(key) === level);

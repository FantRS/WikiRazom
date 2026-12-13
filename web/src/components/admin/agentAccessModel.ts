import type { GrantDto, Level, SpaceDto } from "../../api.js";

export type Kind = "space" | "page";

/** One line of the access tree: a space root or a page. `key` is `space:<id>` or `page:<id>`. */
export interface Row {
    key: string;
    kind: Kind;
    id: string;
    spaceId: string;
    spaceName: string;
    title: string;
    depth: number;
    parentKey: string | null;
}

export interface Loaded {
    spaces: SpaceDto[];
    rows: Row[];
    /** The agent's own explicit grants, keyed by row key. Group grants are not shown here. */
    grants: Record<string, GrantDto>;
}

/** A row with its resolved access: the explicit level, or the nearest explicit ancestor's level. */
export interface Resolved extends Row {
    explicitLevel: Level | undefined;
    /** Id of the agent's own grant on this row, used to remove it. Undefined when the row inherits. */
    explicitGrantId: string | undefined;
    level: Level;
    /** The row whose explicit grant decides the level; null when nothing is granted anywhere above. */
    sourceKey: string | null;
}

/** Resolves every row in tree order: a row keeps its own grant, else takes its parent's resolved level. */
export function resolve(rows: Row[], grants: Record<string, GrantDto>): Map<string, Resolved> {
    const out = new Map<string, Resolved>();
    for (const row of rows) {
        const explicit = grants[row.key];
        const parent = row.parentKey ? out.get(row.parentKey) : undefined;
        if (explicit) {
            out.set(row.key, { ...row, explicitLevel: explicit.level, explicitGrantId: explicit.id, level: explicit.level, sourceKey: row.key });
        } else if (parent) {
            out.set(row.key, { ...row, explicitLevel: undefined, explicitGrantId: undefined, level: parent.level, sourceKey: parent.sourceKey });
        } else {
            out.set(row.key, { ...row, explicitLevel: undefined, explicitGrantId: undefined, level: "none", sourceKey: null });
        }
    }
    return out;
}

/**
 * The loaded access with one row's grant set, or removed when `grant` is null. Used as a `setData` updater, so a
 * response for one row merges into the latest state instead of overwriting another row's change.
 */
export function withGrant(loaded: Loaded, key: string, grant: GrantDto | null): Loaded {
    const grants = { ...loaded.grants };
    if (grant) grants[key] = grant;
    else delete grants[key];
    return { ...loaded, grants };
}

/** Busy rows form a set, so a request on one row neither blocks nor clears the request on another. */
export function withKeyBusy(busy: ReadonlySet<string>, key: string, isBusy: boolean): ReadonlySet<string> {
    if (busy.has(key) === isBusy) return busy;
    const next = new Set(busy);
    if (isBusy) next.add(key);
    else next.delete(key);
    return next;
}

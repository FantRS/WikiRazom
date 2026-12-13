import type { DiscoveryActor, DiscoveryItem } from "../../discovery.js";

/** Consecutive changes of one author in one space fold into one entry while they stay within this window of the newest. */
export const GROUP_WINDOW_MS = 2 * 60 * 60 * 1000;

/** One line of the feed: a single change, or a run of changes by one author in one space shown as one line. */
export type FeedEntry =
    | { kind: "single"; key: string; item: DiscoveryItem }
    | { kind: "group"; key: string; actor: DiscoveryActor; spaceName: string; items: DiscoveryItem[] };

/**
 * Whether `item` continues the run that `head` (its newest member) starts. Same author (type and id) and same space, and
 * no further than GROUP_WINDOW_MS from the head. A change without an author never groups.
 */
function continuesRun(head: DiscoveryItem, item: DiscoveryItem): boolean {
    const a = head.updatedBy;
    const b = item.updatedBy;
    if (!a || !b) return false;
    if (a.type !== b.type || a.id !== b.id || head.spaceId !== item.spaceId) return false;
    // An unparsable date gives NaN, and NaN never passes the window check.
    return Math.abs(Date.parse(head.updatedAt) - Date.parse(item.updatedAt)) <= GROUP_WINDOW_MS;
}

/**
 * Folds a latest-first feed into entries. Only neighbours can join a run, so the order of the feed is kept and each entry
 * sits where its first change sat. A run is measured from its newest change. A run of one is a single entry.
 */
export function groupFeed(items: DiscoveryItem[]): FeedEntry[] {
    const entries: FeedEntry[] = [];
    let run: DiscoveryItem[] = [];

    const flush = (): void => {
        const [first] = run;
        if (first === undefined) return;
        const actor = first.updatedBy;
        if (run.length > 1 && actor) {
            entries.push({ kind: "group", key: `group-${first.pageId}`, actor, spaceName: first.spaceName, items: run });
        } else {
            for (const item of run) entries.push({ kind: "single", key: item.pageId, item });
        }
    };

    for (const item of items) {
        const head = run[0];
        if (head !== undefined && continuesRun(head, item)) {
            run.push(item);
        } else {
            flush();
            run = [item];
        }
    }
    flush();
    return entries;
}

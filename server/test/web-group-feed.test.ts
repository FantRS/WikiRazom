import { describe, expect, it } from "vitest";
import { type FeedEntry, GROUP_WINDOW_MS, groupFeed } from "../../web/src/components/home/groupFeed.js";
import type { DiscoveryActor, DiscoveryItem } from "../../web/src/discovery.js";

// The feed is latest-first. Times are minutes before a fixed moment, so every gap in a test is exact.
const NOW = Date.parse("2026-10-17T12:00:00.000Z");
const minutesBefore = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const person = (id: string): DiscoveryActor => ({ id, name: `Людина ${id}`, type: "user" });
const agent = (id: string): DiscoveryActor => ({ id, name: `Агент ${id}`, type: "agent" });

function change(page: string, by: DiscoveryActor | null, minutesAgo: number, spaceId = "s1", spaceName = "Інструкції"): DiscoveryItem {
    return {
        pageId: page,
        title: `Сторінка ${page}`,
        spaceId,
        spaceKey: spaceId.toUpperCase(),
        spaceName,
        spaceIcon: "book",
        updatedAt: minutesBefore(minutesAgo),
        updatedBy: by,
        version: 1,
        excerpt: "",
    };
}

/** The shape of each entry, compact enough to compare whole: "s:<page>" for a single change, "g:<pages>" for a group. */
const shape = (entries: FeedEntry[]): string[] =>
    entries.map((e) => (e.kind === "single" ? `s:${e.item.pageId}` : `g:${e.items.map((i) => i.pageId).join(",")}`));

describe("groupFeed", () => {
    it("returns no entries for an empty feed", () => {
        expect(groupFeed([])).toEqual([]);
    });

    it("keeps a lone change as a single entry, unchanged", () => {
        const item = change("a", person("1"), 0);
        expect(groupFeed([item])).toEqual([{ kind: "single", key: "a", item }]);
    });

    it("folds consecutive changes of one author in one space into one group, newest first", () => {
        const items = [change("a", person("1"), 0), change("b", person("1"), 10), change("c", person("1"), 30)];
        const entries = groupFeed(items);
        expect(entries).toHaveLength(1);
        const [group] = entries;
        expect(group).toMatchObject({ kind: "group", key: "group-a", spaceName: "Інструкції", actor: person("1") });
        expect(group.kind === "group" ? group.items.map((i) => i.pageId) : []).toEqual(["a", "b", "c"]);
    });

    it("does not group changes by different authors, even when they are next to each other", () => {
        const items = [change("a", person("1"), 0), change("b", person("2"), 5)];
        expect(shape(groupFeed(items))).toEqual(["s:a", "s:b"]);
    });

    it("keeps an agent apart from a person with the same id", () => {
        const items = [change("a", person("7"), 0), change("b", agent("7"), 5)];
        expect(shape(groupFeed(items))).toEqual(["s:a", "s:b"]);
    });

    it("does not group one author's changes across different spaces, and keeps each space's run", () => {
        const items = [
            change("a", person("1"), 0, "s1", "Інструкції"),
            change("b", person("1"), 5, "s2", "Команди"),
            change("c", person("1"), 8, "s2", "Команди"),
        ];
        expect(shape(groupFeed(items))).toEqual(["s:a", "g:b,c"]);
    });

    it("counts the 2 hour window from the newest change of the run, and includes its edge", () => {
        const edge = [change("a", person("1"), 0), change("b", person("1"), 120)];
        expect(GROUP_WINDOW_MS).toBe(120 * 60_000);
        expect(shape(groupFeed(edge))).toEqual(["g:a,b"]);
    });

    it("starts a new run once a change is more than 2 hours from the newest one, not from the previous one", () => {
        // 90 min after the newest is still in the window; 180 min after the newest is not, even though it is 90 after "b".
        const items = [change("a", person("1"), 0), change("b", person("1"), 90), change("c", person("1"), 180)];
        expect(shape(groupFeed(items))).toEqual(["g:a,b", "s:c"]);
    });

    it("keeps a change just outside the window apart", () => {
        const items = [change("a", person("1"), 0), change("b", person("1"), 121)];
        expect(shape(groupFeed(items))).toEqual(["s:a", "s:b"]);
    });

    it("only neighbours join a run, so the feed order holds and each entry sits where its first change was", () => {
        const items = [
            change("a", person("1"), 0),
            change("b", person("1"), 10),
            change("c", person("2"), 20),
            change("d", person("1"), 30),
            change("e", person("1"), 40),
        ];
        const entries = groupFeed(items);
        expect(shape(entries)).toEqual(["g:a,b", "s:c", "g:d,e"]);
        expect(entries.map((e) => e.key)).toEqual(["group-a", "c", "group-d"]);
    });

    it("never groups changes that have no author", () => {
        const items = [change("a", null, 0), change("b", null, 5)];
        expect(shape(groupFeed(items))).toEqual(["s:a", "s:b"]);
    });

    it("never groups changes whose dates cannot be read", () => {
        const broken = { ...change("b", person("1"), 5), updatedAt: "не дата" };
        expect(shape(groupFeed([change("a", person("1"), 0), broken]))).toEqual(["s:a", "s:b"]);
    });

    it("does not change the input list", () => {
        const items = [change("a", person("1"), 0), change("b", person("1"), 5)];
        const copy = [...items];
        groupFeed(items);
        expect(items).toEqual(copy);
    });
});

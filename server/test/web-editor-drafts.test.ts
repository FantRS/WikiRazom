/**
 * Local drafts in browser storage. When the browser refuses a write (its storage is full), only drafts that are older
 * than DRAFT_MAX_AGE_MS, or unreadable, are dropped, and the write is tried once more. Recent drafts of other pages are
 * kept, and a write that still does not fit is reported with false, so the editor can warn the author.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDraft, draftCopies, DRAFT_MAX_AGE_MS, newDraftSession, readDraft, writeDraft, type EditorDraft } from "../../web/src/editor/drafts.js";

/** Stand-in for window.localStorage with room for a fixed number of entries: a new entry past that throws, as a full browser does. */
class LimitedStorage {
    private readonly items = new Map<string, string>();
    private readonly maxEntries: number;

    constructor(maxEntries: number) {
        this.maxEntries = maxEntries;
    }

    get length(): number {
        return this.items.size;
    }

    key(index: number): string | null {
        return Array.from(this.items.keys())[index] ?? null;
    }

    getItem(key: string): string | null {
        return this.items.get(key) ?? null;
    }

    removeItem(key: string): void {
        this.items.delete(key);
    }

    setItem(key: string, value: string): void {
        if (!this.items.has(key) && this.items.size >= this.maxEntries) throw new Error("QuotaExceededError");
        this.items.set(key, value);
    }
}

const USER = "user-1";
const DAY = 24 * 60 * 60 * 1000;
const DRAFT_PREFIX = "wikirazom:editor-draft:";

let storage: LimitedStorage;

function installStorage(maxEntries: number): void {
    storage = new LimitedStorage(maxEntries);
    vi.stubGlobal("window", { localStorage: storage });
}

function draft(savedAt: number, markdown: string): EditorDraft {
    return { title: "Сторінка", markdown, savedAt: new Date(savedAt).toISOString(), baseVersion: 3 };
}

beforeEach(() => {
    installStorage(100);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("writeDraft", () => {
    it("keeps drafts in concurrent editors separate, including legacy drafts", () => {
        const first = newDraftSession();
        const second = newDraftSession();
        const now = Date.now();
        writeDraft(USER, "p", draft(now, "Стара"));
        writeDraft(USER, "p", draft(now + 1, "Перша"), first);
        writeDraft(USER, "p", draft(now + 2, "Друга"), second);
        writeDraft(USER, "p-other", draft(now, "Інша"), first);
        writeDraft("other", "p", draft(now, "Чужа"), second);
        expect(draftCopies(USER, "p").map(copy => copy.draft.markdown)).toEqual(["Друга", "Перша", "Стара"]);
        clearDraft(USER, "p", first);
        expect(readDraft(USER, "p", second)?.markdown).toBe("Друга");
        expect(readDraft(USER, "p")?.markdown).toBe("Стара");
    });

    it("preserves a newer autosave in a tab whose draft was restored elsewhere", () => {
        const old = draft(Date.now(), "Стара");
        const current = draft(Date.now(), "Нова");
        writeDraft(USER, "p", old, "other");
        writeDraft(USER, "p", current, "other");
        clearDraft(USER, "p", "other", old);
        expect(readDraft(USER, "p", "other")).toEqual(current);
        clearDraft(USER, "p", "other", current);
        expect(readDraft(USER, "p", "other")).toBeNull();
    });
    it("saves and reads a draft while the browser has room", () => {
        expect(writeDraft(USER, "page-a", draft(Date.now(), "Текст"))).toBe(true);
        expect(readDraft(USER, "page-a")?.markdown).toBe("Текст");
    });

    it("when the browser is full, drops the drafts older than the limit and saves the new one", () => {
        installStorage(2);
        const now = Date.now();
        expect(writeDraft(USER, "old", draft(now - 40 * DAY, "Старий"))).toBe(true);
        expect(writeDraft(USER, "recent", draft(now, "Свіжий"))).toBe(true);

        expect(writeDraft(USER, "new", draft(now, "Новий"))).toBe(true);
        expect(readDraft(USER, "old")).toBeNull();
        expect(readDraft(USER, "recent")?.markdown).toBe("Свіжий");
        expect(readDraft(USER, "new")?.markdown).toBe("Новий");
    });

    it("keeps drafts younger than the limit, and reports a write that still does not fit", () => {
        installStorage(2);
        const now = Date.now();
        writeDraft(USER, "young", draft(now - (DRAFT_MAX_AGE_MS - DAY), "Молодий"));
        writeDraft(USER, "recent", draft(now, "Свіжий"));

        expect(writeDraft(USER, "new", draft(now, "Новий"))).toBe(false);
        expect(readDraft(USER, "young")?.markdown).toBe("Молодий");
        expect(readDraft(USER, "recent")?.markdown).toBe("Свіжий");
        expect(readDraft(USER, "new")).toBeNull();
    });

    it("drops unreadable drafts of the app when the browser is full, and leaves other keys alone", () => {
        installStorage(3);
        storage.setItem("theme", "dark");
        storage.setItem(`${DRAFT_PREFIX}${USER}:broken`, "{не JSON");
        writeDraft(USER, "recent", draft(Date.now(), "Свіжий"));

        expect(writeDraft(USER, "new", draft(Date.now(), "Новий"))).toBe(true);
        expect(storage.getItem(`${DRAFT_PREFIX}${USER}:broken`)).toBeNull();
        expect(storage.getItem("theme")).toBe("dark");
        expect(readDraft(USER, "recent")?.markdown).toBe("Свіжий");
    });

    it("replaces the page's own draft without dropping anyone else's", () => {
        installStorage(2);
        const now = Date.now();
        writeDraft(USER, "page-a", draft(now - 40 * DAY, "Старий"));
        writeDraft(USER, "recent", draft(now, "Свіжий"));

        expect(writeDraft(USER, "page-a", draft(now, "Оновлений"))).toBe(true);
        expect(readDraft(USER, "page-a")?.markdown).toBe("Оновлений");
        expect(readDraft(USER, "recent")?.markdown).toBe("Свіжий");
    });
});

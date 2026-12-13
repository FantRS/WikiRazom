/**
 * Line counts of a proposal ("+N −M"): the counting itself, the numbers stored when a proposal is written, the list that
 * shows them, the lazy fill of old open rows, and the cases where counting fails or gives up. Counting never changes who
 * can see a proposal, and a failed count never fails the write.
 */
import { diffLines } from "diff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "../src/db.js";
import { countChangedLines, countDiffLines } from "../src/proposal-stats.js";
import type { Actor } from "../src/types.js";
import { type PayloadFixture, startPayloadFixture } from "./helpers/payload-fixture.js";

vi.mock("diff", async (importOriginal) => {
    const actual = await importOriginal<typeof import("diff")>();
    return { ...actual, diffLines: vi.fn(actual.diffLines) };
});

let fx: PayloadFixture;

beforeAll(async () => {
    fx = await startPayloadFixture();
}, 60_000);

afterAll(async () => {
    await fx?.close();
});

/** A user with an edit grant on the fixture space, or with no grant at all. */
async function newUser(name: string, grantEdit: boolean): Promise<Actor> {
    const id = newId();
    const email = `${id}@diffstat.test.local`;
    await fx.db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', FALSE)", [id, email, name]);
    if (grantEdit) {
        await fx.svc.setGrant(fx.admin, { resourceType: "space", resourceId: fx.spaceId, principalType: "user", principalId: id, level: "edit" });
    }
    return { type: "user", id, name, email, isAdmin: false };
}

async function newPage(contentMd: string) {
    return fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Обсяги зміни", contentMd });
}

/** The two stored columns of one proposal, as the database has them. */
async function storedCounts(id: string) {
    return fx.db.one<{ added_lines: number | null; removed_lines: number | null }>(
        "SELECT added_lines, removed_lines FROM proposals WHERE id = $1",
        [id],
    );
}

/** Every SQL statement the database receives while `fn` runs (queries and single-row reads alike). */
async function recordSql<T>(fn: () => Promise<T>): Promise<{ value: T; sql: string[] }> {
    const spies = [vi.spyOn(fx.db, "query"), vi.spyOn(fx.db, "one")];
    try {
        const value = await fn();
        const sql = spies.flatMap((s) => s.mock.calls.map((c) => String(c[0])));
        return { value, sql };
    } finally {
        for (const s of spies) s.mockRestore();
    }
}

const isUpdate = (sql: string) => /UPDATE proposals/.test(sql);

describe("counting lines", () => {
    it("counts added and removed lines of a finished diff, leaving blank lines out", () => {
        expect(
            countDiffLines([
                { op: "same", text: "a" },
                { op: "add", text: "b" },
                { op: "add", text: "" },
                { op: "add", text: "   " },
                { op: "del", text: "c" },
                { op: "del", text: "d" },
            ]),
        ).toEqual({ added: 1, removed: 2 });
    });

    it("counts a replaced line as one removed and one added", async () => {
        expect(await countChangedLines("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual({ added: 2, removed: 1 });
    });

    it("counts a paragraph appended to a text without a final line break as one added line", async () => {
        expect(await countChangedLines("a\nb", "a\nb\nc")).toEqual({ added: 1, removed: 0 });
    });

    it("counts nothing for an unchanged text", async () => {
        expect(await countChangedLines("один\nдва\n", "один\nдва\n")).toEqual({ added: 0, removed: 0 });
    });

    it("counts no blank lines, whether they are added or removed", async () => {
        expect(await countChangedLines("a\nb\n", "a\n\n\nb\n")).toEqual({ added: 0, removed: 0 });
        expect(await countChangedLines("a\n\n\nb\n", "a\nb\n")).toEqual({ added: 0, removed: 0 });
    });

    it("counts a new page as all of its non-blank lines added and none removed", async () => {
        expect(await countChangedLines("", "Рядок один\n\nРядок два\nРядок три\n")).toEqual({ added: 3, removed: 0 });
    });

    it("counts an emptied page as all of its lines removed", async () => {
        expect(await countChangedLines("x\ny\n", "")).toEqual({ added: 0, removed: 2 });
    });

    it("gives null for a diff the library gives up on (too large)", async () => {
        vi.mocked(diffLines).mockReturnValueOnce(undefined as never);
        expect(await countChangedLines("a", "b")).toBeNull();
    });

    it("gives null, not an error, when counting throws", async () => {
        vi.mocked(diffLines).mockImplementationOnce(() => {
            throw new Error("boom");
        });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            expect(await countChangedLines("a", "b")).toBeNull();
        } finally {
            warn.mockRestore();
        }
    });
});

describe("stored counts", () => {
    it("an edit proposal stores its counts when it is created, and the list returns them", async () => {
        // Paragraphs separated by blank lines, as the editor saves them.
        const page = await newPage("a\n\nb\n\nc\n");
        const editor = await newUser("Редактор", true);
        const dto = await fx.svc.createProposal(editor, {
            kind: "edit",
            pageId: page.id,
            baseVersion: page.version,
            contentMd: "a\n\nB\n\nC\n",
        });
        expect(await storedCounts(dto.id)).toEqual({ added_lines: 2, removed_lines: 2 });
        const listed = (await fx.svc.listProposals(fx.admin, { pageId: page.id })).find((r) => r.id === dto.id);
        expect(listed).toMatchObject({ addedLines: 2, removedLines: 2 });
    });

    it("the proposal screen's diff has the same counts as the stored numbers, for a paragraph appended at the end", async () => {
        const page = await newPage("a\n\nb");
        const editor = await newUser("Редактор екрана", true);
        const dto = await fx.svc.createProposal(editor, {
            kind: "edit",
            pageId: page.id,
            baseVersion: page.version,
            contentMd: "a\n\nb\n\nc",
        });
        expect(await storedCounts(dto.id)).toEqual({ added_lines: 1, removed_lines: 0 });
        const screen = await fx.svc.getProposal(fx.admin, dto.id);
        expect(countDiffLines(screen.diff ?? [])).toEqual({ added: 1, removed: 0 });
    });

    it("a new page proposal stores its non-blank lines as added", async () => {
        const editor = await newUser("Автор нової сторінки", true);
        const dto = await fx.svc.createProposal(editor, {
            kind: "create",
            spaceId: fx.spaceId,
            title: "Нова сторінка",
            contentMd: "Перший рядок\n\nДругий рядок\n",
        });
        expect(await storedCounts(dto.id)).toEqual({ added_lines: 2, removed_lines: 0 });
    });

    it("a failed count stores null, and the proposal is created anyway", async () => {
        const page = await newPage("m\n");
        const editor = await newUser("Редактор з помилкою", true);
        vi.mocked(diffLines).mockImplementationOnce(() => {
            throw new Error("boom");
        });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "m\nn\n" });
            expect(dto.status).toBe("open");
            expect(await storedCounts(dto.id)).toEqual({ added_lines: null, removed_lines: null });
        } finally {
            warn.mockRestore();
        }
    });

    it("a change too large to count stores null and the proposal is still created", async () => {
        const page = await newPage("великий\n");
        const editor = await newUser("Редактор великої зміни", true);
        vi.mocked(diffLines).mockReturnValueOnce(undefined as never);
        const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "інший\n" });
        expect(dto.status).toBe("open");
        expect(await storedCounts(dto.id)).toEqual({ added_lines: null, removed_lines: null });
    });
});

describe("list and lazy fill", () => {
    it("rows that already have counts add no fill query and no write", async () => {
        const page = await newPage("s\n");
        const editor = await newUser("Редактор для списку", true);
        for (let k = 0; k < 3; k++) {
            await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: `s\nрядок ${k}\n` });
        }
        // Warm up the access cache first, as the other query-count tests do, then measure the steady state.
        await fx.svc.listProposals(fx.admin, { pageId: page.id });
        const first = await recordSql(() => fx.svc.listProposals(fx.admin, { pageId: page.id }));
        expect(first.value).toHaveLength(3);
        expect(first.value.every((r) => r.addedLines !== null && r.removedLines !== null)).toBe(true);
        expect(first.sql.filter(isUpdate)).toEqual([]);
        expect(first.sql.filter((s) => /FROM revisions/.test(s))).toEqual([]);
        const second = await recordSql(() => fx.svc.listProposals(fx.admin, { pageId: page.id }));
        expect(second.sql.length).toBe(first.sql.length);
    });

    it("fills at most 5 old open rows per request, newest first, and the rest on the next requests", async () => {
        const page = await newPage("a\n\nb\n\nc\n");
        const editor = await newUser("Редактор для добору", true);
        const ids: string[] = [];
        for (let k = 0; k < 25; k++) {
            const dto = await fx.svc.createProposal(editor, {
                kind: "edit",
                pageId: page.id,
                baseVersion: page.version,
                contentMd: `a\n\nb${k}\n\nc\n`,
            });
            ids.push(dto.id);
        }
        await fx.db.query("UPDATE proposals SET added_lines = NULL, removed_lines = NULL WHERE id = ANY($1::text[])", [ids]);

        const first = await recordSql(() => fx.svc.listProposals(fx.admin, { pageId: page.id }));
        expect(first.value).toHaveLength(25);
        // One batched write for the 5 filled rows, not one per row.
        expect(first.sql.filter(isUpdate)).toHaveLength(1);
        // The 5 newest are filled in this response; the 20 older ones stay null until the next requests.
        expect(first.value.slice(0, 5).every((r) => r.addedLines === 1 && r.removedLines === 1)).toBe(true);
        expect(first.value.slice(5).every((r) => r.addedLines === null && r.removedLines === null)).toBe(true);
        const nullRows = async () => (await fx.db.query("SELECT id FROM proposals WHERE id = ANY($1::text[]) AND added_lines IS NULL", [ids])).length;
        expect(await nullRows()).toBe(20);

        // Each later request fills the next 5, until none is left.
        for (const left of [15, 10, 5, 0]) {
            await fx.svc.listProposals(fx.admin, { pageId: page.id });
            expect(await nullRows()).toBe(left);
        }
        const all = await fx.svc.listProposals(fx.admin, { pageId: page.id });
        expect(all.every((r) => r.addedLines === 1 && r.removedLines === 1)).toBe(true);
    });

    it("does not fill old or closed proposals; a recent open one is filled", async () => {
        const page = await newPage("x\n\ny\n");
        const editor = await newUser("Редактор для відбору", true);
        const recent = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "x\n\nс\n" });
        const old = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "x\n\nт\n" });
        const closed = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "x\n\nу\n" });
        await fx.db.query("UPDATE proposals SET added_lines = NULL, removed_lines = NULL WHERE page_id = $1", [page.id]);
        await fx.db.query("UPDATE proposals SET created_at = now() - interval '60 days' WHERE id = $1", [old.id]);
        await fx.db.query("UPDATE proposals SET status = 'rejected' WHERE id = $1", [closed.id]);

        const listed = await fx.svc.listProposals(fx.admin, { pageId: page.id });
        expect(listed.find((r) => r.id === recent.id)).toMatchObject({ addedLines: 1, removedLines: 1 });
        expect(listed.find((r) => r.id === old.id)?.addedLines).toBeNull();
        expect(listed.find((r) => r.id === closed.id)?.addedLines).toBeNull();
        expect(await storedCounts(old.id)).toEqual({ added_lines: null, removed_lines: null });
        expect(await storedCounts(closed.id)).toEqual({ added_lines: null, removed_lines: null });
    });

    it("a reader without access gets no counts and triggers no fill; list visibility is unchanged", async () => {
        const page = await newPage("q\n");
        const editor = await newUser("Редактор без доступу", true);
        const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "q\nw\n" });
        await fx.db.query("UPDATE proposals SET added_lines = NULL, removed_lines = NULL WHERE id = $1", [dto.id]);

        const outsider = await newUser("Сторонній користувач", false);
        const seen = await recordSql(() => fx.svc.listProposals(outsider, { pageId: page.id }));
        expect(seen.value).toEqual([]);
        expect(seen.sql.filter(isUpdate)).toEqual([]);
        expect(await storedCounts(dto.id)).toEqual({ added_lines: null, removed_lines: null });
    });
});

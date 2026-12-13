/**
 * A proposal whose change the line diff cannot compare still opens: getProposal answers with the proposal and no diff,
 * without an error, and the review actions keep working. Before this, the 422 made the whole proposal screen fail.
 */
import { diffLines } from "diff";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "../src/db.js";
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

async function newEditor(name: string): Promise<Actor> {
    const id = newId();
    const email = `${id}@large-diff.test.local`;
    await fx.db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, 'x', FALSE)", [id, email, name]);
    await fx.svc.setGrant(fx.admin, { resourceType: "space", resourceId: fx.spaceId, principalType: "user", principalId: id, level: "edit" });
    return { type: "user", id, name, email, isAdmin: false };
}

/** The line diff gives up once: the next diffLines call returns undefined, which lineDiffCapped reports as too large. */
const diffGivesUpOnce = () => vi.mocked(diffLines).mockReturnValueOnce(undefined as never);

describe("a proposal whose diff is too large", () => {
    it("getProposal returns the proposal with diff null and no error", async () => {
        const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Велика зміна", contentMd: "а\n\nб\n" });
        const editor = await newEditor("Автор великої зміни");
        const dto = await fx.svc.createProposal(editor, {
            kind: "edit",
            pageId: page.id,
            baseVersion: page.version,
            title: "Велика зміна",
            contentMd: "а\n\nб\n\nв\n",
            rationale: "Обґрунтування, яке має бути видно навіть без diff",
        });

        diffGivesUpOnce();
        const screen = await fx.svc.getProposal(fx.admin, dto.id);

        expect(screen.diff).toBeNull();
        expect(screen.rationale).toBe("Обґрунтування, яке має бути видно навіть без diff");
        expect(screen.author.name).toBe("Автор великої зміни");
        expect(screen.status).toBe("open");
    });

    it("a new-page proposal too large to compare still opens with diff null", async () => {
        const editor = await newEditor("Автор нової великої сторінки");
        const dto = await fx.svc.createProposal(editor, {
            kind: "create",
            spaceId: fx.spaceId,
            title: "Велика нова сторінка",
            contentMd: "рядок\n",
        });

        diffGivesUpOnce();
        const screen = await fx.svc.getProposal(fx.admin, dto.id);
        expect(screen.diff).toBeNull();
        expect(screen.kind).toBe("create");
    });

    it("accepting still works after the diff could not be computed, and the accepted proposal shows its diff again", async () => {
        const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Прийняття без diff", contentMd: "х\n" });
        const editor = await newEditor("Автор для прийняття");
        const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "х\nу\n" });

        diffGivesUpOnce();
        expect((await fx.svc.getProposal(fx.admin, dto.id)).diff).toBeNull();

        const accepted = await fx.svc.acceptProposal(fx.admin, dto.id);
        expect(accepted.status).toBe("accepted");
        expect((await fx.svc.getProposal(fx.admin, dto.id)).diff).not.toBeNull();
        expect((await fx.svc.getPage(fx.admin, page.id)).contentMd).toContain("у");
    });

    it("rejecting still works after the diff could not be computed", async () => {
        const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Відхилення без diff", contentMd: "ш\n" });
        const editor = await newEditor("Автор для відхилення");
        const dto = await fx.svc.createProposal(editor, { kind: "edit", pageId: page.id, baseVersion: page.version, contentMd: "ш\nщ\n" });

        diffGivesUpOnce();
        expect((await fx.svc.getProposal(fx.admin, dto.id)).diff).toBeNull();

        const rejected = await fx.svc.rejectProposal(fx.admin, dto.id, { note: "не потрібно" });
        expect(rejected.status).toBe("rejected");
    });
});

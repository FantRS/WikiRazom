/**
 * The HTTP route of proposals takes the same field limits as the MCP tools (propose_edit, propose_new_page): a rationale
 * of at most 2000 characters and a title of at most 300. Anything longer is a 400 with a Ukrainian message.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PayloadFixture, startPayloadFixture } from "./helpers/payload-fixture.js";

let fx: PayloadFixture;

beforeAll(async () => {
    fx = await startPayloadFixture();
}, 60_000);

afterAll(async () => {
    await fx?.close();
});

describe("POST /api/proposals field limits", () => {
    it("refuses a rationale longer than 2000 characters with 400 in Ukrainian", async () => {
        const res = await fx.call("POST", "/api/proposals", {
            kind: "create",
            spaceId: fx.spaceId,
            title: "Нова сторінка з довгим обґрунтуванням",
            contentMd: "Текст",
            rationale: "а".repeat(2001),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatchObject({ code: "bad_request", message: "Поле «rationale» занадто велике" });
    });

    it("accepts a rationale of exactly 2000 characters", async () => {
        const res = await fx.call("POST", "/api/proposals", {
            kind: "create",
            spaceId: fx.spaceId,
            title: "Нова сторінка з обґрунтуванням на межі",
            contentMd: "Текст",
            rationale: "б".repeat(2000),
        });
        expect(res.statusCode).toBe(201);
    });

    it("refuses a title longer than 300 characters for a new page", async () => {
        const res = await fx.call("POST", "/api/proposals", {
            kind: "create",
            spaceId: fx.spaceId,
            title: "т".repeat(301),
            contentMd: "Текст",
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatchObject({ code: "bad_request", message: "Поле «title» занадто велике" });
    });

    it("refuses a title longer than 300 characters for an edit", async () => {
        const page = await fx.svc.createPage(fx.admin, { spaceId: fx.spaceId, title: "Сторінка для ліміту назви", contentMd: "а\n" });
        const res = await fx.call("POST", "/api/proposals", {
            kind: "edit",
            pageId: page.id,
            baseVersion: page.version,
            title: "т".repeat(301),
            contentMd: "а\nб\n",
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatchObject({ code: "bad_request", message: "Поле «title» занадто велике" });
    });
});

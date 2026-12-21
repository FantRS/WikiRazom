import { afterEach, describe, expect, it } from "vitest";
import { type CfPageSummary, ConfluenceClient, type ConfluenceClientOptions, ConfluenceError } from "../src/import/confluence/client.js";
import { AppError } from "../src/types.js";
import { FakeConfluence } from "./helpers/confluence-fake.js";

let fake: FakeConfluence;

afterEach(async () => {
    await fake?.stop();
});

async function setup(options: Partial<ConfluenceClientOptions> = {}): Promise<{ client: ConfluenceClient; waits: number[]; baseUrl: string }> {
    const baseUrl = await fake.start();
    const waits: number[] = [];
    const client = new ConfluenceClient({ baseUrl, sleep: async (ms) => void waits.push(ms), ...options });
    return { client, waits, baseUrl };
}

const collect = async <T>(items: AsyncIterable<T>): Promise<T[]> => {
    const out: T[] = [];
    for await (const item of items) out.push(item);
    return out;
};

const pages = (count: number, space = "DOC"): FakeConfluence["pages"] =>
    Array.from({ length: count }, (_, i) => ({ id: String(100 + i), space, title: `Сторінка ${i}`, storage: `<p>${i}</p>` }));

describe("ConfluenceClient", () => {
    it("lists every page of a space across result pages", async () => {
        fake = new FakeConfluence();
        fake.pages = pages(5);
        const { client } = await setup({ pageSize: 2 });
        const listed = await collect(client.spacePages("DOC"));
        expect(listed.map((p: CfPageSummary) => p.id)).toEqual(["100", "101", "102", "103", "104"]);
        expect(fake.requests.filter((r) => r.path.startsWith("/rest/api/content?"))).toHaveLength(3);
    });

    it("works under a context path, as Cloud's /wiki", async () => {
        fake = new FakeConfluence("/wiki");
        fake.spaces = [{ key: "DOC", name: "Документація", homepageId: "100" }];
        fake.pages = [{ id: "100", space: "DOC", title: "Головна", storage: "<p>Привіт</p>", labels: ["інструкція"] }, { id: "101", space: "DOC", title: "Дочірня", parentId: "100" }];
        const { client, baseUrl } = await setup({ pageSize: 1 });
        expect((await client.space("DOC")).homepage).toEqual({ id: "100" });
        expect((await collect(client.search('space = "DOC"'))).map((p) => p.id)).toEqual(["100", "101"]);
        const page = await client.page("101");
        expect(page.ancestors).toEqual([{ id: "100", title: "Головна" }]);
        expect((await client.page("100")).metadata?.labels?.results.map((l) => l.name)).toEqual(["інструкція"]);
        expect(client.webUrl(page._links?.webui)).toBe(`${baseUrl}/pages/viewpage.action?pageId=101`);
        expect(fake.requests.every((r) => r.path.startsWith("/wiki/rest/api/"))).toBe(true);
    });

    it("sends Basic or Bearer credentials", async () => {
        fake = new FakeConfluence();
        fake.spaces = [{ key: "DOC", name: "Д" }];
        fake.authorization = `Basic ${Buffer.from("reader:secret").toString("base64")}`;
        const basic = await setup({ auth: { kind: "basic", user: "reader", password: "secret" } });
        expect((await basic.client.space("DOC")).name).toBe("Д");
        const bearer = new ConfluenceClient({ baseUrl: basic.baseUrl, auth: { kind: "bearer", token: "pat" } });
        fake.authorization = "Bearer pat";
        expect((await bearer.space("DOC")).name).toBe("Д");
    });

    it("does not retry a refused login and says why", async () => {
        fake = new FakeConfluence();
        fake.authorization = "Bearer right";
        const { client, waits } = await setup({ auth: { kind: "bearer", token: "wrong" } });
        const error = await client.space("DOC").catch((err: unknown) => err);
        expect(error).toBeInstanceOf(ConfluenceError);
        expect((error as ConfluenceError).status).toBe(401);
        expect((error as Error).message).toContain("невірний логін або токен");
        expect(waits).toEqual([]);
        expect(fake.requests).toHaveLength(1);
    });

    it("retries 5xx with backoff and 429 after Retry-After", async () => {
        fake = new FakeConfluence();
        fake.pages = pages(1);
        fake.fail("/rest/api/content/100", { status: 503 }, { status: 429, headers: { "retry-after": "7" } });
        const { client, waits } = await setup({ retryDelaysMs: [10, 20, 30] });
        expect((await client.page("100")).title).toBe("Сторінка 0");
        expect(waits).toEqual([10, 7_000]);
    });

    it("reports an HTML answer such as an SSO login page without retrying it", async () => {
        fake = new FakeConfluence();
        fake.fail("/rest/api/space", { status: 200, headers: { "content-type": "text/html" } });
        const { client, waits } = await setup();
        const error = await client.space("DOC").catch((err: unknown) => err);
        expect(error).toBeInstanceOf(ConfluenceError);
        expect((error as Error).message).toContain("не JSON");
        expect(waits).toEqual([]);
    });

    it("caps a hostile Retry-After and gives up after the last retry", async () => {
        fake = new FakeConfluence();
        fake.fail("/rest/api/space", { status: 429, headers: { "retry-after": "999999" } }, { status: 502 }, { status: 502 });
        const { client, waits } = await setup({ retryDelaysMs: [10, 20] });
        const error = await client.space("DOC").catch((err: unknown) => err);
        expect((error as ConfluenceError).status).toBe(502);
        expect(waits).toEqual([60_000, 20]);
    });

    it("never has more requests in flight than its limit", async () => {
        fake = new FakeConfluence();
        fake.pages = pages(12);
        fake.delayMs = 20;
        const { client } = await setup({ concurrency: 3 });
        const loaded = await Promise.all(fake.pages.map((p) => client.page(p.id)));
        expect(loaded).toHaveLength(12);
        expect(fake.maxInFlight).toBe(3);
    });

    it("downloads attachments within the size limit", async () => {
        fake = new FakeConfluence();
        fake.pages = pages(1);
        const data = Buffer.from("файл з даними");
        fake.attachments = [{ id: "a1", pageId: "100", title: "звіт 1.txt", data, mediaType: "text/plain" }];
        const { client } = await setup();
        const [attachment] = await collect(client.attachments("100"));
        expect(await client.download(attachment, 1024)).toEqual(data);
        const tooLarge = await client.download(attachment, 4).catch((err: unknown) => err);
        expect(tooLarge).toBeInstanceOf(AppError);
        expect((tooLarge as AppError).status).toBe(413);
    });

    it("refuses an oversized file sent without Content-Length and does not retry it", async () => {
        fake = new FakeConfluence();
        fake.pages = pages(1);
        fake.chunkedFiles = true;
        fake.attachments = [{ id: "a1", pageId: "100", title: "big.bin", data: Buffer.alloc(64 * 1024, 1), mediaType: "application/octet-stream" }];
        const { client, waits } = await setup();
        const [attachment] = await collect(client.attachments("100"));
        const tooLarge = await client.download(attachment, 1024).catch((err: unknown) => err);
        expect((tooLarge as AppError).status).toBe(413);
        expect(waits).toEqual([]);
    });

    it("refuses links that leave the Confluence origin", async () => {
        fake = new FakeConfluence();
        const { client } = await setup();
        await expect(client.download({ id: "x", title: "x", _links: { download: "https://evil.example.test/x" } }, 10)).rejects.toThrow(/за межі/);
        expect(fake.requests).toHaveLength(0);
    });
});


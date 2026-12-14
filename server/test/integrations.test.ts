import { afterEach, expect, it, vi } from "vitest";
import { runSearch, type SearchRow } from "../src/search/run.js";
import type { Db } from "../src/db.js";
import { scanFile } from "../src/scanner.js";

afterEach(() => { vi.unstubAllEnvs(); });

it("ізолює додаткові збіги за відсутності текстових результатів", async () => {
    const empty = (admin: boolean) => runSearch({} as Db, {
        admin, query: "", mode: "all", limit: 20, readableIds: async () => [],
    });
    const owner = await empty(true);
    owner.hits.push({ pageId: "private" } as SearchRow);
    expect((await empty(false)).hits).toEqual([]);
});

it("відхиляє файл, якщо налаштований сканер недоступний", async () => {
    vi.stubEnv("WIKI_SCAN", "unavailable");
    await expect(scanFile(Buffer.from("test"))).rejects.toMatchObject({ status: 503, code: "scanner_unavailable" });
});

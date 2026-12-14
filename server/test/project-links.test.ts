import { expect, it, vi } from "vitest";
import { projectLinkReader } from "../src/studio.js";

it("об’єднує одночасні читання зв’язків схем, не повторює стару відповідь", async () => {
    const query = vi.fn().mockResolvedValueOnce([{ project_id: "1", space_id: "s" }]).mockResolvedValueOnce([]);
    const read = projectLinkReader({ query });
    const batch = await Promise.all(Array.from({ length: 100 }, () => read()));
    expect(query).toHaveBeenCalledTimes(1);
    expect(batch.every(rows => rows.length === 1)).toBe(true);
    expect(await read()).toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
});

it("відновлює читання після помилки бази", async () => {
    const query = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce([]);
    const read = projectLinkReader({query});
    await expect(read()).rejects.toThrow("timeout");
    expect(await read()).toEqual([]);
});

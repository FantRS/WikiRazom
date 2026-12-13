/**
 * Wall-clock budget for the outbound request: a receiver that never answers must be given up on within 5 s.
 * The result of the same call is checked in webhooks.test.ts.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { postBody } from "../src/outbound.js";

describe("outbound request", () => {
    it("gives up on a receiver that never answers within 5 s", async () => {
        const server = createServer(() => undefined); // accepts the request and never responds
        const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
        try {
            const started = Date.now();
            await postBody(`http://127.0.0.1:${port}/slow`, { "content-type": "application/json" }, "{}", { allowPrivate: true, timeoutMs: 150 });
            expect(Date.now() - started).toBeLessThan(5_000);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

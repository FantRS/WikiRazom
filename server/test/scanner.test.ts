import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import { scanFile } from "../src/scanner.js";

it("ClamAV перевіряє повний потік та забороняє збереження за непевної відповіді", async () => {
    const bytes = Buffer.from("Тестове вкладення");
    const received: Buffer[] = [];
    const replies = ["OK", "Synthetic FOUND", "limit ERROR", ""];
    const server = createServer(socket => {
        let data = Buffer.alloc(0);
        socket.on("data", part => {
            data = Buffer.concat([data,Buffer.from(part)]);
            if (data.length < bytes.length + 18) return;
            received.push(data);
            const reply = replies.shift();
            if (reply) {
                socket.write("stream: ");
                socket.end(reply + "\0");
            } else socket.end();
        });
    });
    await new Promise<void>((ok,fail) => server.once("error",fail).listen(0,"127.0.0.1",ok));
    try {
        vi.stubEnv("WIKI_SCAN","clamav");
        vi.stubEnv("WIKI_CLAMD_HOST","127.0.0.1");
        vi.stubEnv("WIKI_CLAMD_PORT",String((server.address() as {port:number}).port));
        await expect(scanFile(bytes)).resolves.toBeUndefined();
        for (const status of [422,503,503]) await expect(scanFile(bytes)).rejects.toMatchObject({status});
        expect(received).toHaveLength(4);
        for (const data of received) {
            expect(data.subarray(0,10).toString()).toBe("zINSTREAM\0");
            expect(data.readUInt32BE(10)).toBe(bytes.length);
            expect(data.subarray(14,-4)).toEqual(bytes);
            expect(data.readUInt32BE(data.length-4)).toBe(0);
        }
        await new Promise<void>(done => server.close(() => done()));
        await expect(scanFile(bytes)).rejects.toMatchObject({status:503});
    } finally {
        vi.unstubAllEnvs();
        if (server.listening) server.close();
    }
});

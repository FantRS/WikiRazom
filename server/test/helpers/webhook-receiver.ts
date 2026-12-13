/**
 * Local HTTP receiver for webhook tests: records every request it gets and answers each path with its scripted steps
 * (200 by default). Shared by adversarial-integrations.test.ts and perf-adversarial-integrations.test.ts.
 */
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (check()) return true;
        await sleep(20);
    }
    return check();
}

export function safeJson(text: string): Record<string, any> {
    try {
        return JSON.parse(text) as Record<string, any>;
    } catch {
        return {};
    }
}


export interface Hit {
    path: string;
    headers: IncomingHttpHeaders;
    body: string;
    json: Record<string, any>;
}

export type Step = number | { status: number; location?: string; bodyBytes?: number };

export interface Receiver {
    base: string;
    port: number;
    hits: Hit[];
    script(path: string, steps: Step[]): void;
    close(): Promise<void>;
}

export async function startReceiver(): Promise<Receiver> {
    const hits: Hit[] = [];
    const scripts = new Map<string, Step[]>();
    const server: Server = createHttpServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            const path = req.url ?? "/";
            hits.push({ path, headers: req.headers, body, json: safeJson(body) });
            const queue = scripts.get(path) ?? [];
            const next = queue.length ? (queue.shift() as Step) : 200;
            scripts.set(path, queue);
            const step = typeof next === "number" ? { status: next } : next;
            const headers: Record<string, string> = { "content-type": "text/plain" };
            if (step.location) headers.location = step.location;
            res.writeHead(step.status, headers);
            res.end(step.bodyBytes ? Buffer.alloc(step.bodyBytes, 0x61) : "ok");
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    return {
        base: `http://127.0.0.1:${port}`,
        port,
        hits,
        script(path, steps) {
            scripts.set(path, [...steps]);
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

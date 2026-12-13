import { afterEach, describe, expect, it } from "vitest";
import { type AiDone, streamAi } from "../../web/src/ai/client.js";
import { writeResultReady } from "../../web/src/ai/writeResult.js";

// The browser side of a cut-off answer: the done event's truncated flag reaches onDone, and a truncated write result
// is never ready, so Замінити and Вставити нижче stay disabled for it.

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

/** A 200 response that streams the given SSE events, the way the server writes them. */
function eventStream(events: { event: string; data: unknown }[]): Response {
    const text = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
    return new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

function stubStream(events: { event: string; data: unknown }[]): void {
    globalThis.fetch = (async () => eventStream(events)) as typeof fetch;
}

describe("streamAi: done carries the truncated flag", () => {
    it("passes truncated=true from a cut-off answer to onDone", async () => {
        stubStream([
            { event: "delta", data: { text: "Частковий переклад" } },
            { event: "done", data: { model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 2048, truncated: true } },
        ]);
        const done: AiDone[] = [];
        await streamAi(
            "/ai/write",
            { action: "translate_en", text: "текст" },
            {
                onDelta: () => undefined,
                onDone: (d) => done.push(d),
                onError: (message) => {
                    throw new Error(`неочікувана помилка: ${message}`);
                },
            },
        );
        expect(done).toHaveLength(1);
        expect(done[0]).toEqual({ model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 2048, truncated: true });
    });

    it("passes truncated=false when the done event has no flag (a complete answer)", async () => {
        stubStream([
            { event: "delta", data: { text: "Повна відповідь" } },
            { event: "done", data: { model: "claude-haiku-5-5", inputTokens: 900, outputTokens: 40 } },
        ]);
        const done: AiDone[] = [];
        await streamAi(
            "/ai/write",
            { action: "fix", text: "текст" },
            {
                onDelta: () => undefined,
                onDone: (d) => done.push(d),
                onError: () => undefined,
            },
        );
        expect(done).toHaveLength(1);
        expect(done[0].truncated).toBe(false);
    });
});

describe("writeResultReady: what Замінити and Вставити нижче may act on", () => {
    const complete = { streaming: false, error: null, result: "Готовий текст", truncated: false };

    it("is ready for a complete, non-empty result", () => {
        expect(writeResultReady(complete)).toBe(true);
    });

    it("is not ready while the stream runs, after an error, or for an empty result", () => {
        expect(writeResultReady({ ...complete, streaming: true })).toBe(false);
        expect(writeResultReady({ ...complete, error: "AI-сервіс перервав відповідь" })).toBe(false);
        expect(writeResultReady({ ...complete, result: "   " })).toBe(false);
    });

    it("is not ready for a cut-off result, so the partial text cannot replace the selection", () => {
        expect(writeResultReady({ ...complete, truncated: true })).toBe(false);
    });
});

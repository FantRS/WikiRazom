import { afterEach, describe, expect, it } from "vitest";
import { streamAi } from "../../web/src/ai/client.js";
import { runEndPatch, STOPPED_MESSAGE } from "../../web/src/ai/runOutcome.js";

// The Stop path of the AI drawer: a stopped answer keeps the text that arrived and is marked as incomplete, so it does
// not look complete. streamAi reports nothing after an abort; runEndPatch decides how the message ends.

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("runEndPatch: how a finished run is recorded on its message", () => {
    it("marks a stopped answer that already has text as stopped, without an error", () => {
        expect(runEndPatch({ aborted: true, settled: false, text: "Частина відповіді" })).toEqual({
            streaming: false,
            stoppedEarly: true,
        });
    });

    it("keeps the error for a stop before any text arrived (empty or whitespace-only)", () => {
        const expected = { streaming: false, stoppedEarly: false, error: STOPPED_MESSAGE };
        expect(runEndPatch({ aborted: true, settled: false, text: "" })).toEqual(expected);
        expect(runEndPatch({ aborted: true, settled: false, text: " \n " })).toEqual(expected);
    });

    it("leaves a complete answer unmarked", () => {
        expect(runEndPatch({ aborted: false, settled: true, text: "Повна відповідь" })).toEqual({
            streaming: false,
            stoppedEarly: false,
        });
    });

    it("does not mark an answer that already finished when the stop arrived", () => {
        expect(runEndPatch({ aborted: true, settled: true, text: "Повна відповідь" })).toEqual({
            streaming: false,
            stoppedEarly: false,
        });
    });

    it("does not mark a stream that ended with an error on its own", () => {
        expect(runEndPatch({ aborted: false, settled: true, text: "Частина" })).toEqual({
            streaming: false,
            stoppedEarly: false,
        });
    });
});

describe("streamAi on Stop: no done or error arrives, the run ends with its partial text", () => {
    it("delivers the text that arrived, then ends silently after the abort", async () => {
        const encoder = new TextEncoder();
        globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
            const signal = init?.signal;
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(encoder.encode(`event: delta\ndata: ${JSON.stringify({ text: "Частковий" })}\n\n`));
                    // Like a real fetch body, the stream fails with AbortError when the request is aborted.
                    signal?.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")));
                },
            });
            return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
        }) as typeof fetch;

        const stop = new AbortController();
        const deltas: string[] = [];
        const ended: string[] = [];
        await streamAi(
            "/ai/ask",
            { question: "Підсумок" },
            {
                onDelta: (text) => {
                    deltas.push(text);
                    // The user presses Stop while the answer streams.
                    stop.abort();
                },
                onDone: () => {
                    ended.push("done");
                },
                onError: (message) => {
                    ended.push(message);
                },
            },
            stop.signal,
        );

        expect(ended).toEqual([]);
        expect(runEndPatch({ aborted: stop.signal.aborted, settled: false, text: deltas.join("") })).toEqual({
            streaming: false,
            stoppedEarly: true,
        });
    });
});

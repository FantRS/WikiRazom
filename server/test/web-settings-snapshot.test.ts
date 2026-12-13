import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { streamAi } from "../../web/src/ai/client.js";
import { ApiError } from "../../web/src/api.js";
import { loadClientPayload, SETTINGS_STALE_EVENT } from "../../web/src/settings/api.js";
import { flattenPayload, resolveSettings } from "../../web/src/settings/model.js";
import { createStatusCache } from "../../web/src/statusCache.js";
import { fetchVoiceStatus, transcribeAudio } from "../../web/src/voice/client.js";

// The settings snapshot a page works from and the status caches that follow it. A server error on the signed-in snapshot
// must not swap in the public subset; without a snapshot the AI and dictation switches stay off; a refusal for a
// feature or configuration reason asks for a fresh snapshot, and an ordinary failure does not.

type Route = (url: string, init?: RequestInit) => Response | "throw";

const ORIGIN = "https://wiki.example";
const originalFetch = globalThis.fetch;
const originalWindow = (globalThis as { window?: unknown }).window;

let calls: string[];
let dispatched: string[];
let route: Route;

beforeEach(() => {
    calls = [];
    dispatched = [];
    route = () => json({}, 200);
    (globalThis as { window?: unknown }).window = {
        location: { origin: ORIGIN },
        dispatchEvent: (event: Event) => {
            dispatched.push(event.type);
            return true;
        },
    };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        const answer = route(url, init);
        if (answer === "throw") throw new TypeError("fetch failed");
        return answer;
    }) as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
});

function json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const envelope = (code: string, message: string) => ({ error: { code, message } });

const noopHandlers = () => ({
    onDelta: () => undefined,
    onDone: () => undefined,
    onError: () => undefined,
});

describe("loadClientPayload: the public subset only when signed out or refused", () => {
    it("returns the signed-in view when the client endpoint answers", async () => {
        const view = { values: { "ai.enabled": false, "appearance.accent": "teal" } };
        route = (url) => (url === "/api/settings/client" ? json(view, 200) : json({}, 500));

        await expect(loadClientPayload()).resolves.toEqual(view);
        expect(calls).toEqual(["/api/settings/client"]);
    });

    it("falls back to the public subset when signed out (401)", async () => {
        const publicView = { values: { "general.workspaceName": "Тест" } };
        route = (url) =>
            url === "/api/settings/client"
                ? json(envelope("unauthorized", "Сесію завершено"), 401)
                : json(publicView, 200);

        await expect(loadClientPayload()).resolves.toEqual(publicView);
        expect(calls).toEqual(["/api/settings/client", "/api/settings/public"]);
    });

    it("falls back to the public subset when the endpoint refuses (403)", async () => {
        const publicView = { values: { "general.workspaceName": "Тест" } };
        route = (url) =>
            url === "/api/settings/client" ? json(envelope("forbidden", "Немає доступу"), 403) : json(publicView, 200);

        await expect(loadClientPayload()).resolves.toEqual(publicView);
        expect(calls).toEqual(["/api/settings/client", "/api/settings/public"]);
    });

    it("rethrows a server error instead of replacing the loaded snapshot with the public subset", async () => {
        route = () => json(envelope("internal", "збій"), 500);

        const failure = loadClientPayload();
        await expect(failure).rejects.toBeInstanceOf(ApiError);
        await expect(failure).rejects.toMatchObject({ status: 500 });
        expect(calls).toEqual(["/api/settings/client"]);
    });

    it("rethrows a network failure instead of falling back", async () => {
        route = () => "throw";

        await expect(loadClientPayload()).rejects.toMatchObject({ status: 0, code: "network" });
        expect(calls).toEqual(["/api/settings/client"]);
    });
});

describe("resolveSettings: AI and dictation stay off until a snapshot switches them on", () => {
    it("keeps every AI and dictation switch off without a snapshot", () => {
        const settings = resolveSettings(null);

        expect(settings.ai).toEqual({
            enabled: false,
            featurePalette: false,
            featurePanel: false,
            featurePage: false,
            featureEditor: false,
            featureProposals: false,
        });
        expect(settings.voice.enabled).toBe(false);
    });

    it("keeps them off for the public subset, and keeps its branding", () => {
        const settings = resolveSettings(flattenPayload({ values: { "general.workspaceName": "Тест" } }));

        expect(settings.general.workspaceName).toBe("Тест");
        expect(settings.ai.enabled).toBe(false);
        expect(settings.ai.featurePage).toBe(false);
        expect(settings.voice.enabled).toBe(false);
    });

    it("reads the switches a signed-in snapshot carries, on or off", () => {
        const settings = resolveSettings(
            flattenPayload({
                values: {
                    "ai.enabled": true,
                    "ai.featurePage": false,
                    "ai.featurePanel": true,
                    "voice.enabled": true,
                    "voice.provider": "browser",
                },
            }),
        );

        expect(settings.ai.enabled).toBe(true);
        expect(settings.ai.featurePage).toBe(false);
        expect(settings.ai.featurePanel).toBe(true);
        expect(settings.ai.featureEditor).toBe(false);
        expect(settings.voice.enabled).toBe(true);
        expect(settings.voice.provider).toBe("browser");
    });

    it("keeps the documented defaults for every other value a snapshot omits", () => {
        const settings = resolveSettings(null);

        expect(settings.appearance.accent).toBe("brand");
        expect(settings.appearance.fontScale).toBe(100);
        expect(settings.voice.provider).toBe("openai");
        expect(settings.voice.maxSeconds).toBe(300);
        expect(settings.google.enabled).toBe(false);
    });
});

describe("refusals for a feature or configuration reason ask for a fresh snapshot", () => {
    it("streamAi asks for a fresh snapshot on 403 (feature off)", async () => {
        route = () => json(envelope("forbidden", "AI-функцію вимкнено"), 403);

        await expect(streamAi("/ai/ask", { question: "x" }, noopHandlers())).rejects.toMatchObject({ status: 403 });
        expect(dispatched).toEqual([SETTINGS_STALE_EVENT]);
    });

    it("streamAi asks for a fresh snapshot on 503 (no key)", async () => {
        route = () => json(envelope("ai_disabled", "AI не налаштовано"), 503);

        await expect(streamAi("/ai/ask", { question: "x" }, noopHandlers())).rejects.toMatchObject({ status: 503 });
        expect(dispatched).toEqual([SETTINGS_STALE_EVENT]);
    });

    it("streamAi does not ask for anything on a bad request or a completed answer", async () => {
        route = () => json(envelope("bad_request", "Запит некоректний"), 400);
        await expect(streamAi("/ai/ask", { question: "" }, noopHandlers())).rejects.toMatchObject({ status: 400 });
        expect(dispatched).toEqual([]);

        route = () =>
            new Response('event: done\ndata: {"model":"m","inputTokens":1,"outputTokens":1}\n\n', {
                status: 200,
                headers: { "Content-Type": "text/event-stream; charset=utf-8" },
            });
        await streamAi("/ai/ask", { question: "x" }, noopHandlers());
        expect(dispatched).toEqual([]);
    });

    it("transcribeAudio asks for a fresh snapshot on 400 (the provider became the browser)", async () => {
        route = () => json(envelope("bad_request", "Розпізнавання в браузері"), 400);

        const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
        await expect(transcribeAudio(audio, { polish: false })).rejects.toMatchObject({ status: 400 });
        expect(calls).toEqual(["/api/voice/transcribe"]);
        expect(dispatched).toEqual([SETTINGS_STALE_EVENT]);
    });

    it("transcribeAudio does not ask for anything on a recording that is too large", async () => {
        route = () => json(envelope("too_large", "Запис занадто довгий"), 413);

        const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
        await expect(transcribeAudio(audio, { polish: false })).rejects.toMatchObject({ status: 413 });
        expect(dispatched).toEqual([]);
    });

    it("a refused status request does not ask again, so the status cannot loop", async () => {
        route = () => json(envelope("forbidden", "Диктування вимкнено"), 503);

        await expect(fetchVoiceStatus()).rejects.toMatchObject({ status: 503 });
        expect(dispatched).toEqual([]);
    });
});

describe("createStatusCache: one request shared, kept on success, asked again after a forget", () => {
    it("shares one request in flight and keeps a successful answer", async () => {
        let loads = 0;
        const cache = createStatusCache(async () => {
            loads += 1;
            return "ok";
        });

        expect(cache.peek()).toBeNull();
        await expect(Promise.all([cache.get(), cache.get()])).resolves.toEqual(["ok", "ok"]);
        expect(loads).toBe(1);
        expect(cache.peek()).toBe("ok");

        await cache.get();
        expect(loads).toBe(1);
    });

    it("does not keep a failed request, so the next get asks again", async () => {
        let attempts = 0;
        const cache = createStatusCache(async () => {
            attempts += 1;
            if (attempts === 1) throw new Error("down");
            return "up";
        });

        await expect(cache.get()).rejects.toThrow("down");
        expect(cache.peek()).toBeNull();
        await expect(cache.get()).resolves.toBe("up");
        expect(attempts).toBe(2);
    });

    it("forget drops the kept answer, so the next get reads the server again", async () => {
        let value = "off";
        const cache = createStatusCache(async () => value);

        await expect(cache.get()).resolves.toBe("off");
        value = "on";
        cache.forget();

        expect(cache.peek()).toBeNull();
        await expect(cache.get()).resolves.toBe("on");
        expect(cache.peek()).toBe("on");
    });

    it("an answer to a request that was forgotten is not stored", async () => {
        const resolvers: Array<(value: string) => void> = [];
        const cache = createStatusCache(() => new Promise<string>((resolve) => resolvers.push(resolve)));

        const first = cache.get();
        cache.forget();
        const second = cache.get();

        resolvers[0]("stale");
        await expect(first).resolves.toBe("stale");
        expect(cache.peek()).toBeNull();

        resolvers[1]("fresh");
        await expect(second).resolves.toBe("fresh");
        expect(cache.peek()).toBe("fresh");
    });
});

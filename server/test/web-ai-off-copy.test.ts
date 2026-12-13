/**
 * What a user and an admin read when AI is off (web/src/ai). The server's ai_disabled text names an environment variable
 * (ANTHROPIC_API_KEY), which a user cannot change, so a user must not see it. The admin hint must point at the AI settings
 * instead: the key and the master switch are set there, and they apply on the next request without a restart.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AI_OFF_MESSAGE, describeAiError, streamAi } from "../../web/src/ai/client.js";
import { AI_ADMIN_OFF_HINT } from "../../web/src/ai/useAiStatus.js";
import { ApiError } from "../../web/src/api.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

const ENV_NAME = "ANTHROPIC_API_KEY";
const SERVER_AI_DISABLED_TEXT = "AI не налаштовано: додайте ANTHROPIC_API_KEY";

/** Makes the next fetch answer with the JSON error envelope the server uses. */
function refuse(status: number, code: string, message: string): void {
    globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { code, message } }), {
            status,
            headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
}

const noopHandlers = {
    onDelta: () => undefined,
    onDone: () => undefined,
    onError: () => undefined,
};

/** The error streamAi raises for a refusal before the stream starts. */
async function refusalOf(status: number, code: string, message: string): Promise<unknown> {
    refuse(status, code, message);
    try {
        await streamAi("/ai/ask", { question: "питання" }, noopHandlers);
    } catch (error: unknown) {
        return error;
    }
    throw new Error("streamAi did not reject");
}

describe("a user is not told about the environment variable", () => {
    it("describes a 503 ai_disabled refusal with the generic text, never the variable name", async () => {
        const error = await refusalOf(503, "ai_disabled", SERVER_AI_DISABLED_TEXT);
        expect(error).toBeInstanceOf(ApiError);
        // The server still sends its text; only the text shown to the person changes.
        expect((error as ApiError).message).toBe(SERVER_AI_DISABLED_TEXT);

        const shown = describeAiError(error);
        expect(shown).toBe(AI_OFF_MESSAGE);
        expect(shown).not.toContain(ENV_NAME);
        expect(shown).not.toContain("server/.env");
        expect(shown).toContain("адміністратора");
    });

    it("keeps the server's own text for other refusals", async () => {
        const error = await refusalOf(429, "rate_limited", "Забагато запитів до AI. Спробуйте пізніше");
        expect(describeAiError(error)).toBe("Забагато запитів до AI. Спробуйте пізніше");
    });

    it("gives the generic answer text for an error that is not an ApiError", () => {
        expect(describeAiError(new Error("boom"))).toBe("Не вдалося отримати відповідь AI");
    });
});

describe("an admin is pointed at the AI settings, not at the file or a restart", () => {
    it("names the settings screen and the two switches it holds", () => {
        expect(AI_ADMIN_OFF_HINT).toContain("Адміністрування → AI");
        expect(AI_ADMIN_OFF_HINT).toContain("ключ API Anthropic");
        expect(AI_ADMIN_OFF_HINT).toContain("Увімкніть AI");
    });

    it("does not send the admin to server/.env, a restart, or the variable name", () => {
        expect(AI_ADMIN_OFF_HINT).not.toContain("server/.env");
        expect(AI_ADMIN_OFF_HINT).not.toContain("перезапуст");
        expect(AI_ADMIN_OFF_HINT).not.toContain(ENV_NAME);
    });
});

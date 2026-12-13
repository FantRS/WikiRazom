import { describe, expect, it } from "vitest";
import { dictationReady, failureMessage, parseVoiceStatus, type VoiceStatus } from "../../web/src/voice/status.js";

const DEFAULT = "Не вдалося розпізнати мовлення";
const BY_STATUS: Record<number, string> = {
    400: "Запис не вдалося обробити. Спробуйте ще раз",
    403: "Диктування недоступне",
    429: "Забагато запитів. Спробуйте трохи пізніше",
    502: "Сервіс розпізнавання тимчасово недоступний",
    503: "Диктування тимчасово недоступне",
};

const status = (patch: Partial<VoiceStatus> = {}): VoiceStatus => ({
    enabled: true,
    provider: "openai",
    maxSeconds: 300,
    language: "uk",
    configured: true,
    ...patch,
});

describe("parseVoiceStatus: the configured flag", () => {
    it("reads configured from the server and treats a missing or non-true flag as not configured", () => {
        const body = { enabled: true, provider: "openai", maxSeconds: 300, language: "uk" };
        expect(parseVoiceStatus({ ...body, configured: true }).configured).toBe(true);
        expect(parseVoiceStatus({ ...body, configured: false }).configured).toBe(false);
        expect(parseVoiceStatus(body).configured).toBe(false);
        expect(parseVoiceStatus({ ...body, configured: "yes" }).configured).toBe(false);
    });
});

describe("dictationReady: when the microphone is offered", () => {
    it("is false without a status, while dictation is off, and while the provider is not configured", () => {
        expect(dictationReady(null)).toBe(false);
        expect(dictationReady(undefined)).toBe(false);
        expect(dictationReady(status({ enabled: false }))).toBe(false);
        expect(dictationReady(status({ configured: false }))).toBe(false);
    });

    it("is true only when dictation is on and the provider is configured", () => {
        expect(dictationReady(status())).toBe(true);
        expect(dictationReady(status({ provider: "browser", configured: true }))).toBe(true);
    });
});

describe("failureMessage: the text a person sees for a failed dictation", () => {
    it("explains a missing configuration in plain words, not the settings wording", () => {
        const serverText = "Ключ OpenAI не задано: додайте його в налаштуваннях голосу";
        expect(failureMessage(503, "voice_not_configured", serverText, BY_STATUS)).toBe(
            "Диктування не налаштовано. Зверніться до адміністратора",
        );
    });

    it("shows the server text of an upstream failure, so a rejected key is not reported as an outage", () => {
        expect(failureMessage(502, "voice_upstream", "Сервіс розпізнавання відхилив ключ", BY_STATUS)).toBe(
            "Сервіс розпізнавання відхилив ключ",
        );
        expect(failureMessage(502, "voice_upstream", "Модель whisper-9 недоступна для цього сервісу", BY_STATUS)).toBe(
            "Модель whisper-9 недоступна для цього сервісу",
        );
    });

    it("says that dictation is switched off, not that it is unavailable to this account", () => {
        expect(failureMessage(403, "forbidden", "Диктування вимкнено", BY_STATUS)).toBe("Диктування вимкнено");
    });

    it("shows the server text for the limits and the timeout, which are written for people", () => {
        expect(failureMessage(413, "too_large", "Аудіо завелике для сервісу розпізнавання", BY_STATUS)).toBe(
            "Аудіо завелике для сервісу розпізнавання",
        );
        expect(failureMessage(504, "voice_timeout", "Сервіс розпізнавання не відповів вчасно", BY_STATUS)).toBe(
            "Сервіс розпізнавання не відповів вчасно",
        );
    });

    it("keeps the status text when the server sends no usable message for a listed code", () => {
        expect(failureMessage(429, "rate_limited", undefined, BY_STATUS)).toBe("Забагато запитів. Спробуйте трохи пізніше");
        expect(failureMessage(429, "rate_limited", "   ", BY_STATUS)).toBe("Забагато запитів. Спробуйте трохи пізніше");
    });

    it("never shows the server text of an unlisted code, and falls back to the status text", () => {
        expect(failureMessage(502, "internal", "stack trace: TypeError at voice.ts", BY_STATUS)).toBe("Сервіс розпізнавання тимчасово недоступний");
        expect(failureMessage(500, "internal", "stack trace: TypeError at voice.ts", BY_STATUS)).toBe(DEFAULT);
    });

    it("does not take an object property name for a code", () => {
        expect(failureMessage(500, "constructor", "x", {})).toBe(DEFAULT);
        expect(failureMessage(500, "__proto__", "x", {})).toBe(DEFAULT);
    });
});

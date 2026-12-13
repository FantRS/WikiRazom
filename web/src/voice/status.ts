/*
 * The dictation status payload, the microphone rule and the texts of failed requests: pure functions with no browser or
 * network code, so the server tests can import them (server/test/web-voice-client.test.ts). client.ts sends the requests.
 */
import type { VoiceProvider } from "../settings/types.js";

export interface VoiceStatus {
    enabled: boolean;
    provider: VoiceProvider;
    /** Longest recording the server accepts, in seconds. */
    maxSeconds: number;
    /** Language of the transcription, e.g. "uk". */
    language: string;
    /** False while the provider has no key, address or model: a recording could not be sent. */
    configured: boolean;
}

export const DEFAULT_MESSAGE = "Не вдалося розпізнати мовлення";

/** Codes whose server message is written for people and holds no secret: it is shown as it is. */
const SHOWN_CODES: ReadonlySet<string> = new Set(["forbidden", "too_large", "rate_limited", "voice_timeout", "voice_upstream"]);

/** Codes whose server message names settings: the person gets this sentence instead. */
const CODE_MESSAGES: ReadonlyMap<string, string> = new Map([
    ["voice_not_configured", "Диктування не налаштовано. Зверніться до адміністратора"],
]);

const PROVIDERS: readonly VoiceProvider[] = ["openai", "local", "browser"];

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** The microphone is offered only when dictation is on and the server can send recordings to its provider. */
export function dictationReady(status: VoiceStatus | null | undefined): boolean {
    return status?.enabled === true && status.configured;
}

/** Reads the status payload. Missing or malformed fields fall back to safe values (voice stays off unless enabled). */
export function parseVoiceStatus(json: unknown): VoiceStatus {
    const data = asRecord(json);
    const provider = PROVIDERS.find((item) => item === data.provider) ?? "openai";
    const maxSeconds = typeof data.maxSeconds === "number" && Number.isFinite(data.maxSeconds) && data.maxSeconds > 0 ? data.maxSeconds : 300;
    const language = typeof data.language === "string" && data.language.trim() ? data.language.trim() : "uk";
    return { enabled: data.enabled === true, provider, maxSeconds, language, configured: data.configured === true };
}

/**
 * The text of a failed request. A code in CODE_MESSAGES gets its own sentence, a code in SHOWN_CODES gets the server's
 * message, and any other failure gets the text of its HTTP status, or the generic one.
 */
export function failureMessage(status: number, code: string, serverMessage: unknown, byStatus: Record<number, string>): string {
    const own = CODE_MESSAGES.get(code);
    if (own) return own;
    if (SHOWN_CODES.has(code) && typeof serverMessage === "string" && serverMessage.trim() !== "") return serverMessage.trim();
    return byStatus[status] ?? DEFAULT_MESSAGE;
}

/*
 * Client of the dictation endpoints: GET /api/voice/status and POST /api/voice/transcribe (multipart, the recording in
 * the field "audio"). Errors arrive as {error:{code,message}}. The Ukrainian texts are chosen here by error code and HTTP
 * status (failureMessage in status.ts). The server's own wording reaches the person only for the codes listed there as
 * SHOWN_CODES, whose messages are written for people and hold no secret.
 */
import { ApiError, UNAUTHORIZED_EVENT } from "../api.js";
import { markSettingsStale } from "../settings/api.js";
import { DEFAULT_MESSAGE, failureMessage, parseVoiceStatus, type VoiceStatus } from "./status.js";

export interface TranscribeOptions {
    language?: string;
    /** What the speech is about, e.g. the page title. */
    context?: string;
    /** Ask the server to clean the text up as Markdown (AI polish). */
    polish: boolean;
}

export interface TranscribeResult {
    text: string;
    provider: string;
    model: string;
    durationMs: number;
    polished: boolean;
}

/** A dictation failure whose message can be shown to the user as it is. */
export class VoiceError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = "VoiceError";
        this.code = code;
    }
}

/** Ukrainian texts of the microphone and browser failures. */
export const MIC_MESSAGES = {
    insecure: "Диктування працює лише через HTTPS або на localhost",
    permission: "Дозвольте доступ до мікрофона в налаштуваннях браузера",
    noDevice: "Мікрофон не знайдено. Підключіть його й спробуйте ще раз",
    busy: "Мікрофон зайнятий іншим застосунком",
    unsupported: "Цей браузер не підтримує запис звуку",
    browserUnsupported: "Диктування недоступне в цьому браузері",
    empty: "Запис порожній. Спробуйте ще раз",
} as const;

const NETWORK_MESSAGE = "Немає з'єднання з сервером";

/** Texts by HTTP status, used when the server's code does not decide the text. */
const TRANSCRIBE_MESSAGES: Record<number, string> = {
    400: "Запис не вдалося обробити. Спробуйте ще раз",
    401: "Сесію завершено. Увійдіть знову",
    403: "Диктування недоступне",
    413: "Запис занадто довгий. Скоротіть його",
    429: "Забагато запитів. Спробуйте трохи пізніше",
    502: "Сервіс розпізнавання тимчасово недоступний",
    503: "Диктування тимчасово недоступне",
};

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** True for the error a cancelled fetch or a stopped read throws. */
export function isAbortError(error: unknown): boolean {
    return asRecord(error).name === "AbortError";
}

/** Sends a request and returns the parsed JSON. Failures become ApiError with the text from failureMessage. */
async function request(path: string, init: RequestInit, messages: Record<number, string>): Promise<unknown> {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
    } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiError(0, "network", NETWORK_MESSAGE);
    }

    const text = await response.text();
    let json: unknown = undefined;
    if (text) {
        try {
            json = JSON.parse(text);
        } catch {
            json = undefined;
        }
    }

    if (!response.ok) {
        if (response.status === 401 && path !== "/voice/status") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
        // 400 (the provider is now the browser), 403 (dictation off) and 503 mean the status or settings here may be stale.
        if (path === "/voice/transcribe" && [400, 403, 503].includes(response.status)) markSettingsStale();
        const error = asRecord(asRecord(json).error);
        const code = typeof error.code === "string" ? error.code : "error";
        throw new ApiError(response.status, code, failureMessage(response.status, code, error.message, messages));
    }
    return json;
}

export async function fetchVoiceStatus(): Promise<VoiceStatus> {
    return parseVoiceStatus(await request("/voice/status", { method: "GET" }, {}));
}

/** The server accepts at most this many characters of context (the page title). */
const CONTEXT_MAX = 300;

/** The container the recorder produced; the server checks the declared type against the bytes, so an empty type becomes WebM. */
function containerFor(mimeType: string): { type: string; extension: string } {
    if (mimeType.includes("ogg")) return { type: mimeType, extension: ".ogg" };
    if (mimeType.includes("mp4")) return { type: mimeType, extension: ".mp4" };
    return { type: mimeType || "audio/webm", extension: ".webm" };
}

/** Sends one recording and returns the transcript. Pass a signal to cancel the upload and the wait. */
export async function transcribeAudio(audio: Blob, options: TranscribeOptions, signal?: AbortSignal): Promise<TranscribeResult> {
    const { type, extension } = containerFor(audio.type);
    const form = new FormData();
    form.append("audio", new File([audio], `dictation${extension}`, { type }));
    if (options.language) form.append("language", options.language);
    const context = options.context?.trim().slice(0, CONTEXT_MAX);
    if (context) form.append("context", context);
    form.append("polish", options.polish ? "1" : "0");

    const data = asRecord(await request("/voice/transcribe", { method: "POST", body: form, signal }, TRANSCRIBE_MESSAGES));
    if (typeof data.text !== "string") throw new ApiError(0, "bad-response", DEFAULT_MESSAGE);
    return {
        text: data.text,
        provider: typeof data.provider === "string" ? data.provider : "",
        model: typeof data.model === "string" ? data.model : "",
        durationMs: typeof data.durationMs === "number" ? data.durationMs : 0,
        polished: data.polished === true,
    };
}

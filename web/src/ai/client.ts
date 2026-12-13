/*
 * Client for the WikiRazom AI endpoints (contract: docs/ai.md). Requests go through fetch; answers arrive as Server-Sent
 * Events and are handed to callbacks while they stream. The Anthropic key stays on the server, so nothing here is secret.
 */
import { ApiError, UNAUTHORIZED_EVENT } from "../api.js";
import { markSettingsStale } from "../settings/api.js";

export interface AiSource {
    /** Number used by the [n] markers in the answer. */
    n: number;
    pageId: string;
    title: string;
    spaceKey: string;
}

export interface AiDone {
    model: string;
    inputTokens: number;
    outputTokens: number;
    /** The answer stopped at the output limit (ai.maxOutputTokens), so it is incomplete. */
    truncated: boolean;
}

export interface AiStatus {
    enabled: boolean;
    model: string | null;
    fastModel: string | null;
}

export interface AiStreamHandlers {
    /** Sent by ask and page requests only, before the first delta. */
    onSources?: (sources: AiSource[]) => void;
    onDelta: (text: string) => void;
    onDone: (done: AiDone) => void;
    /** An in-stream `error` event, or a stream that broke off before `done`. */
    onError: (message: string) => void;
}

export interface AiHistoryItem {
    role: "user" | "assistant";
    content: string;
}

export type AiPageAction = "summary" | "explain" | "actions" | "outdated" | "question";

export type AiWriteAction = "improve" | "shorten" | "expand" | "fix" | "translate_en" | "translate_uk" | "continue" | "draft" | "custom";

/** Upper bound for a question typed by the user (docs/ai.md: 1..2000). */
export const AI_QUESTION_MAX = 2000;

/** Longest Markdown the editor's AI menu sends to /api/ai/write (docs/ai.md: text 0..20000). Longer text is not sent. */
export const AI_WRITE_TEXT_MAX = 20_000;

const NETWORK_MESSAGE = "Немає з'єднання з сервером";
const DEFAULT_MESSAGE = "Не вдалося отримати відповідь AI";
const BROKEN_MESSAGE = "З'єднання з AI перервано. Спробуйте ще раз";

/** Fallback texts when the server sends an error envelope without a message. */
const STATUS_MESSAGES: Record<number, string> = {
    400: "Запит до AI некоректний",
    401: "Сесію завершено. Увійдіть знову",
    403: "AI недоступний для цього облікового запису",
    413: "Текст занадто великий для AI",
    429: "Забагато запитів до AI. Спробуйте пізніше",
    503: "AI тимчасово недоступний",
};

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
    return value && typeof value === "object" ? (value as Json) : {};
}

/** True when a fetch or stream was stopped on purpose (AbortController). */
export function isAbortError(error: unknown): boolean {
    return asRecord(error).name === "AbortError";
}

/**
 * Shown for ai_disabled in place of the server's text. That text names an environment variable, which a user cannot
 * change, so the answer points at the administrator. An admin sees the disabled panel with the settings hint instead.
 */
export const AI_OFF_MESSAGE = "AI-асистент зараз вимкнено. Зверніться до адміністратора вікі";

/** Ukrainian text for any error raised by an AI call. Unknown errors get a generic message. */
export function describeAiError(error: unknown): string {
    if (error instanceof ApiError && error.code === "ai_disabled") return AI_OFF_MESSAGE;
    if (error instanceof ApiError && error.message) return error.message;
    return DEFAULT_MESSAGE;
}

/** Builds the error from a JSON error envelope; a 401 also signs the user out, like api.ts does. */
function failure(response: Response, body: unknown): ApiError {
    if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const error = asRecord(asRecord(body).error);
    const code = typeof error.code === "string" ? error.code : "error";
    const message =
        typeof error.message === "string" && error.message ? error.message : (STATUS_MESSAGES[response.status] ?? DEFAULT_MESSAGE);
    return new ApiError(response.status, code, message);
}

/** Parses the body as JSON when possible; an empty or non-JSON body is simply undefined. */
async function readBody(response: Response): Promise<unknown> {
    try {
        const text = await response.text();
        return text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
        return undefined;
    }
}

/** GET /api/ai/status: whether the server has a key, and which models it uses. No key material. */
export async function aiStatus(signal?: AbortSignal): Promise<AiStatus> {
    let response: Response;
    try {
        response = await fetch("/api/ai/status", { credentials: "same-origin", headers: { Accept: "application/json" }, signal });
    } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiError(0, "network", NETWORK_MESSAGE);
    }

    const body = await readBody(response);
    if (!response.ok) throw failure(response, body);

    const data = asRecord(body);
    return {
        enabled: data.enabled === true,
        model: typeof data.model === "string" ? data.model : null,
        fastModel: typeof data.fastModel === "string" ? data.fastModel : null,
    };
}

type EventSink = (event: string, data: string) => void;

/**
 * Incremental SSE parser. Chunks may end anywhere: inside a line break, inside a field name or between two events.
 * Events are separated by a blank line; "\r\n" is normalised to "\n" on every push.
 */
function createSseParser(onEvent: EventSink) {
    let buffer = "";

    const dispatch = (block: string) => {
        let event = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
            if (!line || line.startsWith(":")) continue;
            const colon = line.indexOf(":");
            const field = colon === -1 ? line : line.slice(0, colon);
            const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
            if (field === "event") event = value;
            else if (field === "data") data.push(value);
        }
        if (data.length > 0) onEvent(event, data.join("\n"));
    };

    return {
        push(chunk: string) {
            buffer = (buffer + chunk).replace(/\r\n/g, "\n");
            let end = buffer.indexOf("\n\n");
            while (end !== -1) {
                dispatch(buffer.slice(0, end));
                buffer = buffer.slice(end + 2);
                end = buffer.indexOf("\n\n");
            }
        },
        /** At the end of the stream: a last event that lacks the closing blank line is still delivered. */
        end() {
            const rest = buffer.replace(/\r\n/g, "\n");
            buffer = "";
            if (rest.trim()) dispatch(rest);
        },
    };
}

/**
 * POSTs to an AI endpoint and reads its event stream. `path` is relative to /api, for example "/ai/ask".
 *
 * Resolves when the stream finishes (done or error event), or when `signal` aborts (no callback is called then).
 * Rejects with ApiError when the server refuses before streaming starts (the JSON error envelope, with a Ukrainian
 * message). Failures after the stream has started go to `handlers.onError`.
 */
export async function streamAi(path: string, body: unknown, handlers: AiStreamHandlers, signal?: AbortSignal): Promise<void> {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
            body: JSON.stringify(body ?? {}),
            signal,
        });
    } catch (error) {
        if (isAbortError(error) || signal?.aborted) return;
        throw new ApiError(0, "network", NETWORK_MESSAGE);
    }

    if (!response.ok) {
        // 403 (feature off) and 503 (no key) mean the AI settings or status on this page may be out of date.
        if (response.status === 403 || response.status === 503) markSettingsStale();
        throw failure(response, await readBody(response));
    }

    const stream = response.body;
    if (!stream) {
        handlers.onError(DEFAULT_MESSAGE);
        return;
    }

    let finished = false;
    const parser = createSseParser((event, raw) => {
        if (finished) return;
        let payload: Json;
        try {
            payload = asRecord(JSON.parse(raw));
        } catch {
            return;
        }
        switch (event) {
            case "sources":
                handlers.onSources?.(Array.isArray(payload.sources) ? (payload.sources as AiSource[]) : []);
                break;
            case "delta":
                if (typeof payload.text === "string") handlers.onDelta(payload.text);
                break;
            case "done":
                finished = true;
                handlers.onDone({
                    model: typeof payload.model === "string" ? payload.model : "",
                    inputTokens: Number(payload.inputTokens ?? 0),
                    outputTokens: Number(payload.outputTokens ?? 0),
                    truncated: payload.truncated === true,
                });
                break;
            case "error":
                finished = true;
                handlers.onError(typeof payload.message === "string" && payload.message ? payload.message : DEFAULT_MESSAGE);
                break;
            default:
                break;
        }
    });

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
        while (!finished) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(decoder.decode(value, { stream: true }));
        }
        if (!finished) {
            parser.push(decoder.decode());
            parser.end();
        }
    } catch (error) {
        if (isAbortError(error) || signal?.aborted) return;
        handlers.onError(BROKEN_MESSAGE);
        return;
    } finally {
        // Closes the connection when the server is still writing (for example after a `done` we did not wait for).
        reader.cancel().catch(() => undefined);
    }

    if (!finished) {
        if (signal?.aborted) return;
        handlers.onError(BROKEN_MESSAGE);
    }
}

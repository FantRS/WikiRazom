/*
 * Errors of the Google integration, turned into short Ukrainian messages. Google's own error text is in English and
 * says more than a reader needs, so only the reason is kept.
 */

export type GoogleErrorCode =
    | "reauth"
    | "cancelled"
    | "denied"
    | "blocked"
    | "forbidden"
    | "not_found"
    | "quota"
    | "unsupported"
    | "too_large"
    | "network"
    | "unavailable"
    | "unknown";

const MESSAGES: Record<GoogleErrorCode, string> = {
    reauth: "Потрібен повторний вхід у Google. Запустіть імпорт ще раз",
    cancelled: "Вхід у Google скасовано",
    denied: "Доступ до Google Drive не надано",
    blocked: "Браузер заблокував вікно входу в Google. Дозвольте спливаючі вікна для цього сайту",
    forbidden: "Немає доступу до файлу",
    not_found: "Файл не знайдено. Можливо, його видалено або він не вибраний у Google Drive",
    quota: "Перевищено квоту Google Drive. Спробуйте пізніше",
    unsupported: "Цей формат Google не можна імпортувати",
    too_large: "Файл завеликий для імпорту",
    network: "Немає з'єднання з Google",
    unavailable: "Google тимчасово недоступний. Спробуйте ще раз",
    unknown: "Не вдалося імпортувати з Google",
};

export class GoogleError extends Error {
    readonly code: GoogleErrorCode;
    /** HTTP status of the Google response, 0 when there was none. */
    readonly status: number;

    constructor(code: GoogleErrorCode, status = 0) {
        super(MESSAGES[code]);
        this.name = "GoogleError";
        this.code = code;
        this.status = status;
    }
}

/** Reasons Drive uses for a 403 that means "too many requests", not "no access". */
const QUOTA_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded", "sharingRateLimitExceeded"]);

function reasonOf(body: unknown): string {
    if (typeof body !== "object" || body === null) return "";
    const errors = (body as { error?: { errors?: { reason?: unknown }[] } }).error?.errors;
    const reason = errors?.[0]?.reason;
    return typeof reason === "string" ? reason : "";
}

/** The error for a failed Google API response. The body is the parsed JSON, or undefined when there was none. */
export function googleErrorFromResponse(status: number, body: unknown): GoogleError {
    if (status === 401) return new GoogleError("reauth", status);
    if (status === 403) return new GoogleError(QUOTA_REASONS.has(reasonOf(body)) ? "quota" : "forbidden", status);
    if (status === 404) return new GoogleError("not_found", status);
    if (status === 400) return new GoogleError("unsupported", status);
    if (status === 413) return new GoogleError("too_large", status);
    if (status === 429) return new GoogleError("quota", status);
    if (status >= 500) return new GoogleError("unavailable", status);
    return new GoogleError("unknown", status);
}

/** The message to show for any error of the import: Google's, the server's (already Ukrainian) or a plain one. */
export function describeGoogleError(error: unknown): string {
    if (error instanceof GoogleError) return error.message;
    if (error instanceof Error && error.message) return error.message;
    return MESSAGES.unknown;
}

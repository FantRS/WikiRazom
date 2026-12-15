const english = () => typeof document !== "undefined" && document.documentElement.lang === "en";
function formats(locale: string) {
    const relativeFormat = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
    const dateTimeFormat = new Intl.DateTimeFormat(locale, {
        day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    });
    return { relativeFormat, dateFormat, dateTimeFormat };
}
const uk = formats("uk-UA"), en = formats("en-GB");
const current = () => english() ? en : uk;

/** True when the value is a parseable timestamp; missing or unparsable values are false. */
export function isValidDate(iso: string | null | undefined): boolean {
    if (!iso) return false;
    return !Number.isNaN(new Date(iso).getTime());
}

/** Parsed timestamp, or null when the value is missing or unparsable. */
function parseDate(iso: string | null | undefined): Date | null {
    if (!iso) return null;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** "5 хв тому", "вчора", "через 3 дні". */
export function formatRelative(iso: string | null | undefined): string {
    const date = parseDate(iso);
    if (!date) return "—";
    const diffMs = date.getTime() - Date.now();
    const abs = Math.abs(diffMs);
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (abs < minute) return "щойно";
    if (abs < hour) return current().relativeFormat.format(Math.round(diffMs / minute), "minute");
    if (abs < day) return current().relativeFormat.format(Math.round(diffMs / hour), "hour");
    if (abs < 30 * day) return current().relativeFormat.format(Math.round(diffMs / day), "day");
    if (abs < 365 * day) return current().relativeFormat.format(Math.round(diffMs / (30 * day)), "month");
    return current().relativeFormat.format(Math.round(diffMs / (365 * day)), "year");
}

export function formatDate(iso: string | null | undefined): string {
    const date = parseDate(iso);
    if (!date) return "—";
    return current().dateFormat.format(date);
}

export function formatDateTime(iso: string | null | undefined): string {
    const date = parseDate(iso);
    if (!date) return "—";
    return current().dateTimeFormat.format(date);
}

/** Whole days from now to the given date; negative when in the future. NaN for an unparsable date. */
export function daysFromNow(iso: string): number {
    return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

/** Converts a YYYY-MM-DD string from a date input to the end of that day (local time) as ISO. */
export function endOfDayIso(ymd: string): string {
    return new Date(`${ymd}T23:59:59`).toISOString();
}

/** File size in Ukrainian units: "512 Б", "1.5 КБ", "2.0 МБ". The unit is chosen after rounding, so 1048575 is "1.0 МБ". */
export function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} Б`;
    const kb = (bytes / 1024).toFixed(1);
    if (Number(kb) < 1024) return `${kb} КБ`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function pluralUk(n: number, one: string, few: string, many: string): string {
    if (typeof document !== "undefined" && document.documentElement.lang === "en") return Math.abs(n) === 1 ? one : many;
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}

export function describeError(error: unknown): string {
    if (error instanceof Error) return error.message;
    return "Сталася невідома помилка";
}

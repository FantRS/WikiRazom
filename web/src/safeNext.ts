/**
 * Validates the ?next= target after sign-in. Only same-origin absolute paths pass; everything else becomes "/".
 *
 * Browsers drop TAB, LF and CR from URLs before resolving them, so "/<TAB>/evil.example" would become a
 * protocol-relative URL. Control characters, whitespace and backslashes are therefore refused in the raw value
 * and again after one decodeURIComponent pass, so an encoded variant cannot slip through either.
 */

const PLACEHOLDER_ORIGIN = "http://x.invalid";

/** Control characters, whitespace and backslashes: none may appear in a same-site target. */
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\s\\]/;

/** Exactly "/" or "/" followed by a character that is neither "/" nor "\" (rules out "//" and "/\"). */
function isSitePath(value: string): boolean {
    if (value === "/") return true;
    if (!/^\/[^/\\]/.test(value)) return false;
    return !FORBIDDEN_CHARS.test(value);
}

export function safeNext(raw: string | null | undefined): string {
    if (!raw || !isSitePath(raw)) return "/";

    let decoded: string;
    try {
        decoded = decodeURIComponent(raw);
    } catch {
        return "/";
    }
    if (!isSitePath(decoded)) return "/";

    try {
        const url = new URL(raw, PLACEHOLDER_ORIGIN);
        return url.origin === PLACEHOLDER_ORIGIN ? raw : "/";
    } catch {
        return "/";
    }
}

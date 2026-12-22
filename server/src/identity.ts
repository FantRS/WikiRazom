/**
 * Identity normalization: two spellings a person reads as the same identity must become one identity.
 *
 *  - e-mail: surrounding whitespace is trimmed, NFKC (full-width forms become ASCII) and lowercase. Invisible
 *    characters (zero-width, bidi controls, word joiner, BOM, soft hyphen) are refused with 400 instead of being
 *    silently removed, so the address the person typed is never stored as a different one.
 *  - names of groups and agents: NFC and trimmed; uniqueness is case-insensitive (checked in SQL with lower()).
 *  - space keys: trimmed; uniqueness is case-insensitive (see schema.sql).
 *
 * Existing rows are brought to the same canonical form at startup (normalizeLegacyIdentities), skipping any row whose
 * canonical form would collide with another row, so an upgrade never rewrites data into a clash.
 */
import type { Db } from "./db.js";
import { badRequest } from "./types.js";

/** Zero-width, bidi-control, word-joiner, invisible-separator, BOM and soft-hyphen characters. */
const INVISIBLE = /[­​-‏‪-‮⁠-⁩﻿]/;
const INVISIBLE_ALL = /[­​-‏‪-‮⁠-⁩﻿]/g;

/** Canonical e-mail for comparison and storage. Refuses invisible characters with 400; the format check stays with the caller. */
export function normalizeEmail(raw: unknown): string {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (INVISIBLE.test(trimmed)) throw badRequest("Некоректна електронна пошта");
    return trimmed.normalize("NFKC").toLowerCase();
}

/** RFC 5321 limit on a whole address. Longer input is refused before any scan of it. */
const MAX_EMAIL_CHARS = 254;

/**
 * Plausible address: one "@", a non-empty local part, a domain with a dot that is neither first nor last, no whitespace.
 * Linear time (the former pattern backtracked quadratically on long dotted domains).
 */
/** The normalized address when `raw` is a plausible one, else undefined: for matching imported people, where a bad address matches nobody. */
export function plausibleEmail(raw: unknown): string | undefined {
    try {
        const email = normalizeEmail(raw);
        return isPlausibleEmail(email) ? email : undefined;
    } catch {
        return undefined;
    }
}

export function isPlausibleEmail(s: string): boolean {
    if (s.length > MAX_EMAIL_CHARS || /\s/.test(s)) return false;
    const at = s.indexOf("@");
    if (at < 1 || s.indexOf("@", at + 1) !== -1) return false;
    const domain = s.slice(at + 1);
    return domain.length >= 3 && domain.slice(1, -1).includes(".");
}

/** Canonical display name for groups and agents: NFC, surrounding whitespace removed. */
export function normalizeName(raw: string): string {
    return raw.normalize("NFC").trim();
}

/** Lenient variant for existing rows only: strips invisible characters instead of refusing (migration use). */
function legacyEmail(raw: string): string {
    return raw.normalize("NFKC").replace(INVISIBLE_ALL, "").trim().toLowerCase();
}

/**
 * Rewrites existing rows to the canonical form, one row at a time. A row whose canonical value is already held by
 * another row is left as it is. Idempotent: a canonical database changes nothing.
 */
export async function normalizeLegacyIdentities(db: Db): Promise<void> {
    const users = await db.query<{ id: string; email: string }>("SELECT id, email FROM users");
    for (const u of users) {
        const next = legacyEmail(u.email);
        if (next === u.email || next === "") continue;
        const clash = await db.one("SELECT 1 AS ok FROM users WHERE email = $1 AND id <> $2", [next, u.id]);
        if (!clash) await db.query("UPDATE users SET email = $2 WHERE id = $1", [u.id, next]);
    }

    // Table names are fixed constants here, never user input.
    for (const table of ["groups", "agents"] as const) {
        const rows = await db.query<{ id: string; name: string }>(`SELECT id, name FROM ${table}`);
        for (const r of rows) {
            const next = normalizeName(r.name);
            if (next === r.name || next === "") continue;
            const clash = await db.one(`SELECT 1 AS ok FROM ${table} WHERE lower(name) = lower($1) AND id <> $2`, [next, r.id]);
            if (!clash) await db.query(`UPDATE ${table} SET name = $2 WHERE id = $1`, [r.id, next]);
        }
    }
}

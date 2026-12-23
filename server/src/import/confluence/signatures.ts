/**
 * Signature blocks of the Digital Signature app for Confluence, as its records come in a directory export (kind
 * "signature", docs/import-confluence.md): the page, the text signed, who signed when, and who was still asked. The
 * import turns them into the page's acknowledgement (server/src/page-acknowledgements.ts).
 */
import { z } from "zod";
import { parseStorage, textOf } from "./xml.js";

/** A signing time: local date and time, then a zone name, an offset or nothing. */
const SIGNED = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(.*)$/;

const record = z.object({
    pageId: z.union([z.number(), z.string()]).transform(String),
    title: z.string().nullish(),
    body: z.string().nullish(),
    signatures: z.record(z.string(), z.string().trim().regex(SIGNED)).default({}),
    missingSignatures: z.array(z.string()).default([]),
});

export interface SignatureBlock {
    pageId: string;
    /** The text signed: the block's body, else its title. */
    statement: string;
    /** User name → signing time as the app wrote it. */
    signatures: [string, string][];
    /** User names asked who had not signed. */
    missing: string[];
}

/** A record as the app stores it: JSON inside an XStream <string>, with raw line breaks in its strings. */
export function parseSignatureBlock(value: string): SignatureBlock {
    const [root] = parseStorage(value);
    // The app leaves line breaks raw in its strings, which JSON does not allow; a space keeps the text readable.
    const json = textOf(root ?? "").replace(/\p{Cc}/gu, " ");
    const block = record.parse(JSON.parse(json));
    return { pageId: block.pageId, statement: (block.body || block.title || "").trim(), signatures: Object.entries(block.signatures), missing: block.missingSignatures };
}

/** Milliseconds `timeZone` is ahead of UTC at the instant `at`. */
function offsetAt(at: number, timeZone: string): number {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
            .formatToParts(at)
            .map((part) => [part.type, Number(part.value)]),
    );
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) - Math.floor(at / 1000) * 1000;
}

/**
 * A signing time as the app writes it, "2024-07-18T15:33:22EEST": UTC for GMT, UTC or Z, the offset when one is given,
 * else the wall clock of `timeZone` (the Confluence server's zone, whose short names the app writes). ISO in UTC.
 */
export function signedAt(raw: string, timeZone: string): string {
    const [, local, zone = ""] = SIGNED.exec(raw.trim()) ?? [];
    if (!local) throw new Error(`Незрозумілий час підпису: ${raw}`);
    if (/^(GMT|UTC|Z)$/i.test(zone)) return new Date(`${local}Z`).toISOString();
    if (/^[+-]\d\d:?\d\d$/.test(zone)) return new Date(`${local}${zone.slice(0, 3)}:${zone.slice(-2)}`).toISOString();
    const wall = Date.parse(`${local}Z`);
    // The offset of the guess, then of the instant it gives: right across a daylight saving change.
    return new Date(wall - offsetAt(wall - offsetAt(wall, timeZone), timeZone)).toISOString();
}

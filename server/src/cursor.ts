/**
 * Opaque pagination cursors for list endpoints. A cursor is the sort key of the last item returned, base64url-encoded
 * JSON. Clients send it back unchanged; anything else is a 400, never a database error.
 */
import { badRequest } from "./types.js";

export function encodeCursor(parts: readonly (string | number)[]): string {
    return Buffer.from(JSON.stringify(parts.map(String)), "utf8").toString("base64url");
}

/** Returns the key parts of a cursor, or undefined when none was sent. Throws 400 for a malformed one. */
export function decodeCursor(raw: string | undefined, arity: number): string[] | undefined {
    if (raw === undefined || raw === "") return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    } catch {
        throw badRequest("Невірний курсор");
    }
    if (!Array.isArray(parsed) || parsed.length !== arity || !parsed.every((p) => typeof p === "string")) {
        throw badRequest("Невірний курсор");
    }
    return parsed as string[];
}

/** Page size limits shared by the list endpoints: default 50, at most 200. */
export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

export const LEVELS = ["none", "read", "comment", "propose", "edit", "admin"] as const;
export type Level = (typeof LEVELS)[number];

export const rank = (l: Level): number => LEVELS.indexOf(l);
export const atLeast = (have: Level, need: Level): boolean => rank(have) >= rank(need);
export const minLevel = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);
export const maxLevel = (a: Level, b: Level): Level => (rank(a) >= rank(b) ? a : b);
export const isLevel = (v: unknown): v is Level => typeof v === "string" && (LEVELS as readonly string[]).includes(v);

/** What an agent token narrows the agent down to. Never widens. */
export interface TokenScope {
    id: string;
    spaceIds: string[] | null; // null = every space the agent can see
    pageIds: string[] | null; // null = no page restriction; each id is a subtree root
    maxLevel: Level; // ceiling for anything done with this token
    tools: string[] | null; // null = every MCP tool allowed by maxLevel
}

export type Actor =
    | { type: "user"; id: string; name: string; email: string; isAdmin: boolean }
    | { type: "agent"; id: string; name: string; token: TokenScope | null };

export class AppError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
    ) {
        super(message);
    }
}
export const notFound = (what = "Не знайдено") => new AppError(404, "not_found", what);
export const forbidden = (what = "Недостатньо прав") => new AppError(403, "forbidden", what);
export const badRequest = (what: string) => new AppError(400, "bad_request", what);
export const conflict = (what: string) => new AppError(409, "conflict", what);
export const unauthorized = (what = "Потрібен вхід") => new AppError(401, "unauthorized", what);

/** Field limits. The routes (zod) and the services check the same numbers, so every caller gets the same answer. */
export const COMMENT_MAX_CHARS = 5000;
export const COMMENT_TOO_LONG = `Коментар — не більше ${COMMENT_MAX_CHARS} символів`;
export const SPACE_NAME_MAX_CHARS = 120;
export const SPACE_DESCRIPTION_MAX_CHARS = 500;
export const SPACE_ICON_MAX_CHARS = 32;

/** Length in code points, the unit a person counts as characters. JavaScript string length counts UTF-16 units instead. */
export const codePointLength = (s: string): number => Array.from(s).length;
/** Control characters and line or paragraph separators: none may appear in a one-line field such as a space icon. */
export const HAS_CONTROL_CHAR = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export type SpaceTextField = "name" | "description" | "icon";

/**
 * One space field as the API accepts it. The name is counted after trimming, as the service stores it. The icon is one
 * line: no control characters. Throws a 400 with the Ukrainian message for the field.
 */
export function checkSpaceField(field: SpaceTextField, value: string): void {
    if (field === "name" && codePointLength(value.trim()) > SPACE_NAME_MAX_CHARS) {
        throw badRequest(`Назва простору — не більше ${SPACE_NAME_MAX_CHARS} символів`);
    }
    if (field === "description" && codePointLength(value) > SPACE_DESCRIPTION_MAX_CHARS) {
        throw badRequest(`Опис простору — не більше ${SPACE_DESCRIPTION_MAX_CHARS} символів`);
    }
    if (field === "icon" && (codePointLength(value) > SPACE_ICON_MAX_CHARS || HAS_CONTROL_CHAR.test(value))) {
        throw badRequest(`Іконка простору — не більше ${SPACE_ICON_MAX_CHARS} символів, без керівних знаків`);
    }
}

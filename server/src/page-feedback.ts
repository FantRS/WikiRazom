/**
 * Reader feedback on a page: "Чи була сторінка корисною?" and an optional note under it (web/src/components/page/FeedbackBar.tsx).
 * One answer per person and page; a new answer replaces the old one. A reader sees only their own answer. The totals
 * are for editors, the page owner and admins; other people's notes are never returned here. Humans only: an agent
 * cannot answer, and an agent is given no answers.
 */
import type { Db } from "./db.js";
import { stillValid } from "./discovery.js";
import { pageChainLevels } from "./permissions.js";
import { type Actor, atLeast, forbidden, type Level, notFound } from "./types.js";

/** A stored note is at most this many characters (code points). Longer input is cut, not refused. */
export const FEEDBACK_NOTE_CHARS = 500;

const PAGE_NOT_FOUND = "Сторінку не знайдено";
const HUMANS_ONLY = "Відповідати можуть лише люди";
const MAX_ID_CHARS = 128;

export interface MyFeedback {
    helpful: boolean;
    comment: string;
}

export interface FeedbackSummary {
    helpful: number;
    notHelpful: number;
}

export interface PageFeedback {
    /** The actor's own answer; null for agents and for people who have not answered. */
    mine: MyFeedback | null;
    /** Totals, shown to editors, the page owner and admins; null for everyone else. */
    summary: FeedbackSummary | null;
}

export interface FeedbackInput {
    helpful: boolean;
    comment?: string;
}

interface PageRow {
    id: string;
    owner_id: string | null;
    version: number | string;
}

/** Ids come from the URL: anything implausible is "not found", never a database error. */
const plausibleId = (id: string): boolean => id.length > 0 && id.length <= MAX_ID_CHARS && !id.includes("\u0000");

/**
 * The note as stored: control characters removed (line breaks and tabs kept), line breaks normalised to \n, outer
 * white space trimmed, and the text cut to FEEDBACK_NOTE_CHARS code points.
 */
export function cleanNote(raw: string): string {
    const text = raw.replace(/\r\n?/g, "\n").replace(/\p{Cc}/gu, (ch) => (ch === "\n" || ch === "\t" ? ch : ""));
    return [...text.trim()].slice(0, FEEDBACK_NOTE_CHARS).join("").trimEnd();
}

/** A page the actor can read, and the actor's level on it. Missing, deleted, archived and hidden pages all look the same. */
export async function readablePage(db: Db, actor: Actor, pageId: string): Promise<{ page: PageRow; level: Level }> {
    if (!plausibleId(pageId) || !(await stillValid(db, actor))) throw notFound(PAGE_NOT_FOUND);
    const page = await db.one<PageRow>(
        `SELECT p.id, p.owner_id, p.version FROM pages p JOIN spaces s ON s.id = p.space_id
         WHERE p.id = $1 AND p.deleted_at IS NULL AND s.archived_at IS NULL`,
        [pageId],
    );
    if (!page) throw notFound(PAGE_NOT_FOUND);
    const chain = await pageChainLevels(db, actor, pageId);
    const level = chain?.levels.get(pageId) ?? "none";
    if (!atLeast(level, "read")) throw notFound(PAGE_NOT_FOUND);
    return { page, level };
}

/** The people who look after a page: its editors, its owner and admins. */
export function looksAfter(actor: Actor, level: Level, page: PageRow): boolean {
    if (actor.type === "user" && (actor.isAdmin || actor.id === page.owner_id)) return true;
    return atLeast(level, "edit");
}

async function totalsOf(db: Db, pageId: string): Promise<FeedbackSummary> {
    const row = await db.one<{ helpful: number; not_helpful: number }>(
        `SELECT COUNT(*) FILTER (WHERE helpful)::int AS helpful, COUNT(*) FILTER (WHERE NOT helpful)::int AS not_helpful
         FROM page_feedback WHERE page_id = $1`,
        [pageId],
    );
    return { helpful: Number(row?.helpful ?? 0), notHelpful: Number(row?.not_helpful ?? 0) };
}

async function myAnswerOf(db: Db, userId: string, pageId: string): Promise<MyFeedback | null> {
    const row = await db.one<{ helpful: boolean; comment: string }>(
        "SELECT helpful, comment FROM page_feedback WHERE page_id = $1 AND user_id = $2",
        [pageId, userId],
    );
    return row ? { helpful: row.helpful, comment: row.comment } : null;
}

/** The actor's answer and, for editors, the totals. Readable pages only. */
export async function getFeedback(db: Db, actor: Actor, pageId: string): Promise<PageFeedback> {
    const { page, level } = await readablePage(db, actor, pageId);
    const mine = actor.type === "user" ? await myAnswerOf(db, actor.id, page.id) : null;
    const summary = looksAfter(actor, level, page) ? await totalsOf(db, page.id) : null;
    return { mine, summary };
}

/** Creates or replaces the actor's answer. The page version is kept with it, so a later edit can be told apart. */
export async function setFeedback(db: Db, actor: Actor, pageId: string, input: FeedbackInput): Promise<PageFeedback> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    const { page, level } = await readablePage(db, actor, pageId);
    const comment = cleanNote(input.comment ?? "");
    const row = await db.one<{ helpful: boolean; comment: string }>(
        `INSERT INTO page_feedback (page_id, user_id, helpful, comment, page_version)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (page_id, user_id) DO UPDATE SET helpful = EXCLUDED.helpful, comment = EXCLUDED.comment,
             page_version = EXCLUDED.page_version, updated_at = now()
         RETURNING helpful, comment`,
        [page.id, actor.id, input.helpful, comment, Number(page.version)],
    );
    if (!row) throw notFound(PAGE_NOT_FOUND);
    const summary = looksAfter(actor, level, page) ? await totalsOf(db, page.id) : null;
    return { mine: { helpful: row.helpful, comment: row.comment }, summary };
}

/**
 * Removes the actor's own answer. Idempotent, and needs no read access: it touches only the actor's own row, so a page
 * that became hidden does not block taking one's answer back.
 */
export async function removeFeedback(db: Db, actor: Actor, pageId: string): Promise<void> {
    if (actor.type !== "user") throw forbidden(HUMANS_ONLY);
    if (!plausibleId(pageId)) return;
    await db.query("DELETE FROM page_feedback WHERE page_id = $1 AND user_id = $2", [pageId, actor.id]);
}

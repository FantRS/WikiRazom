/**
 * Weekly digest: stale and soon-due pages by space, open proposals (oldest first), last week's changes and comments.
 * It is an admin-level summary of every space, so the channels it goes to must be trusted with page titles.
 * Scope (deliberate): admin-level channels see titles from all spaces; bodies and comment text are never included.
 *
 * Channels: Telegram (sendMessage, long text split into parts of at most 4000 characters), e-mail (SMTP),
 * and a JSON webhook ({"text": ...}, Slack/Mattermost style). Times are the server's local time (set TZ).
 */
import type { Db } from "./db.js";
import { postBody } from "./outbound.js";
import { getSetting, setSetting } from "./settings.js";
import { isPlainAddress, sendMail, type SmtpConfig, type SmtpSecurity } from "./smtp.js";
import { badRequest, forbidden, type Actor } from "./types.js";

type DbDate = Date | string;

export type DigestChannel = "telegram" | "email" | "webhook";

export interface DigestConfig {
    telegram?: { token: string; chatId: string; apiBase?: string };
    email?: { smtp: SmtpConfig; to: string[] };
    webhookUrl?: string;
    allowPrivateWebhook?: boolean;
    timeoutMs?: number;
}

export interface DigestSchedule {
    /** ISO weekday: 1 = Monday ... 7 = Sunday. */
    day: number;
    /** Local hour 0..23. A digest missed because the server was down is sent later the same day. */
    hour: number;
}

export interface DigestContent {
    title: string;
    week: string;
    since: string;
    until: string;
    text: string;
    counts: { stale: number; dueSoon: number; openProposals: number; versions: number; comments: number };
}

export interface ChannelResult {
    channel: DigestChannel;
    ok: boolean;
    error: string | null;
}

export interface DigestSendResult {
    week: string;
    sentAt: string;
    trigger: "manual" | "schedule";
    results: ChannelResult[];
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const LIST_LIMIT = 20;
const TELEGRAM_PART = 4000;
const STATE_KEY = "digest.state";
const RETRIES_MS = [5 * 60_000, 30 * 60_000];
type DigestState = Partial<DigestSendResult> & { retries?: number };

const assertAdmin = (a: Actor): void => {
    if (a.type !== "user" || !a.isAdmin) throw forbidden();
};

// ---------------------------------------------------------------------------
// Configuration from the environment
// ---------------------------------------------------------------------------

const splitList = (v: string | undefined): string[] =>
    (v ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

function intFrom(raw: string, name: string, min: number, max: number): number {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} має бути цілим числом від ${min} до ${max}`);
    return n;
}

function parseSecure(raw: string | undefined): SmtpSecurity | undefined {
    if (!raw?.trim()) return undefined;
    const v = raw.trim().toLowerCase();
    if (v === "starttls" || v === "tls" || v === "none") return v;
    throw new Error("SMTP_SECURE: допустимі значення starttls, tls або none");
}

/**
 * Reads the digest settings. A half-filled channel (token without chat id, DIGEST_TO without SMTP_HOST) is an error,
 * so it is reported at startup instead of silently sending nothing.
 */
export function digestFromEnv(env: NodeJS.ProcessEnv): { config: DigestConfig; schedule: DigestSchedule } {
    const config: DigestConfig = {};
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = env.TELEGRAM_CHAT_ID?.trim();
    if (token || chatId) {
        if (!token || !chatId) throw new Error("Для Telegram задайте обидві змінні: TELEGRAM_BOT_TOKEN і TELEGRAM_CHAT_ID");
        config.telegram = { token, chatId };
    }

    // Comma-joined list: each address becomes its own recipient (its own RCPT TO). A malformed one stops the start.
    const listed = splitList(env.DIGEST_TO);
    const badAddress = listed.find((a) => !isPlainAddress(a));
    if (badAddress !== undefined) throw new Error(`DIGEST_TO: некоректна адреса «${badAddress}» (адреси розділяються комами)`);
    const to = [...new Set(listed)];
    if (to.length > 0) {
        if (!env.SMTP_HOST?.trim()) throw new Error("Для пошти дайджесту потрібна змінна SMTP_HOST");
        const port = env.SMTP_PORT?.trim() ? intFrom(env.SMTP_PORT.trim(), "SMTP_PORT", 1, 65535) : undefined;
        const secure = parseSecure(env.SMTP_SECURE) ?? (port === 465 ? "tls" : "starttls");
        const from = env.SMTP_FROM?.trim() || env.SMTP_USER?.trim();
        if (!from) throw new Error("Задайте SMTP_FROM (або SMTP_USER) для листів дайджесту");
        config.email = {
            to,
            smtp: { host: env.SMTP_HOST.trim(), port, secure, user: env.SMTP_USER?.trim() || undefined, pass: env.SMTP_PASS, from },
        };
    }

    const hook = env.DIGEST_WEBHOOK_URL?.trim();
    if (hook) {
        let url: URL;
        try {
            url = new URL(hook);
        } catch {
            throw new Error("DIGEST_WEBHOOK_URL: некоректна адреса");
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("DIGEST_WEBHOOK_URL має бути http(s)://");
        // Refused, not stripped: a silently dropped password would make the channel fail with a confusing 401 later.
        if (url.username || url.password) {
            throw new Error("DIGEST_WEBHOOK_URL не повинен містити логін і пароль (user:password@); прибрийте їх з адреси");
        }
        config.webhookUrl = url.toString();
    }
    config.allowPrivateWebhook = env.WEBHOOK_ALLOW_PRIVATE === "1";

    const schedule: DigestSchedule = {
        day: intFrom(env.DIGEST_DAY?.trim() || "1", "DIGEST_DAY", 1, 7),
        hour: intFrom(env.DIGEST_HOUR?.trim() || "9", "DIGEST_HOUR", 0, 23),
    };
    return { config, schedule };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** ISO weekday of a local date: 1 = Monday ... 7 = Sunday. */
export function isoDay(d: Date): number {
    return d.getDay() === 0 ? 7 : d.getDay();
}

/** ISO week key such as "2026-W42" (weeks run Monday to Sunday). */
export function isoWeekKey(d: Date): string {
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const week = Math.ceil(((date.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
    return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const fmtDate = (d: Date): string =>
    `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;

const toMs = (v: DbDate): number => (v instanceof Date ? v.getTime() : new Date(v).getTime());

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

interface ReviewRow {
    id: string;
    title: string;
    space_key: string;
    space_name: string;
    review_interval_days: number;
    verified_at: DbDate | null;
    updated_at: DbDate;
    owner_name: string | null;
}

interface ProposalRow {
    id: string;
    title: string;
    kind: "edit" | "create";
    page_title: string | null;
    space_key: string;
    author_type: string;
    author_name: string;
    created_at: DbDate;
}

interface ReviewItem {
    title: string;
    due: number;
    owner: string;
    stale: boolean;
}

/** Builds the digest for the week ending at `now`. Only published pages count for review; archived spaces and deleted pages never do. */
export async function buildDigest(db: Db, now: Date): Promise<DigestContent> {
    const nowMs = now.getTime();
    const since = new Date(nowMs - WEEK_MS);
    const soonUntil = nowMs + WEEK_MS;

    // 1. Review deadlines: (verified_at ?? updated_at) + interval, as in services.ts.
    const reviews = await db.query<ReviewRow>(
        `SELECT p.id, p.title, s.key AS space_key, s.name AS space_name, p.review_interval_days,
                p.verified_at, p.updated_at, u.name AS owner_name
         FROM pages p
         JOIN spaces s ON s.id = p.space_id
         LEFT JOIN users u ON u.id = p.owner_id
         WHERE p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'published' AND p.review_interval_days IS NOT NULL`,
    );
    const bySpace = new Map<string, { name: string; stale: ReviewItem[]; soon: ReviewItem[] }>();
    for (const r of reviews) {
        const due = toMs(r.verified_at ?? r.updated_at) + r.review_interval_days * DAY_MS;
        const stale = due < nowMs;
        if (!stale && due > soonUntil) continue;
        const group = bySpace.get(r.space_key) ?? { name: r.space_name, stale: [], soon: [] };
        const item: ReviewItem = { title: r.title, due, owner: r.owner_name ?? "без власника", stale };
        (stale ? group.stale : group.soon).push(item);
        bySpace.set(r.space_key, group);
    }
    const spaceKeys = [...bySpace.keys()].sort();
    for (const key of spaceKeys) {
        const g = bySpace.get(key)!;
        g.stale.sort((x, y) => x.due - y.due);
        g.soon.sort((x, y) => x.due - y.due);
    }

    // 2. Open proposals, oldest first. Agent authors are marked.
    const proposals = await db.query<ProposalRow>(
        `SELECT pr.id, pr.title, pr.kind, pg.title AS page_title, s.key AS space_key, pr.author_type,
                COALESCE(u.name, ag.name, '—') AS author_name, pr.created_at
         FROM proposals pr
         JOIN spaces s ON s.id = pr.space_id
         LEFT JOIN pages pg ON pg.id = pr.page_id
         LEFT JOIN users u ON pr.author_type = 'user' AND u.id = pr.author_id
         LEFT JOIN agents ag ON pr.author_type = 'agent' AND ag.id = pr.author_id
         WHERE pr.status = 'open' AND s.archived_at IS NULL AND (pr.page_id IS NULL OR pg.deleted_at IS NULL)
         ORDER BY pr.created_at ASC, pr.id ASC`,
    );

    // 3. Changes in the last 7 days (a page's first version counts too). Drafts are not news yet: published pages only.
    const sinceIso = since.toISOString();
    const changeTotals = await db.one<{ versions: number; pages: number }>(
        `SELECT COUNT(*)::int AS versions, COUNT(DISTINCT p.id)::int AS pages
         FROM revisions r JOIN pages p ON p.id = r.page_id JOIN spaces s ON s.id = p.space_id
         WHERE r.created_at >= $1::timestamptz AND p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'published'`,
        [sinceIso],
    );
    const changesBySpace = await db.query<{ space_key: string; space_name: string; n: number }>(
        `SELECT s.key AS space_key, s.name AS space_name, COUNT(*)::int AS n
         FROM revisions r JOIN pages p ON p.id = r.page_id JOIN spaces s ON s.id = p.space_id
         WHERE r.created_at >= $1::timestamptz AND p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'published'
         GROUP BY s.key, s.name ORDER BY n DESC, s.key`,
        [sinceIso],
    );
    const topPages = await db.query<{ title: string; space_key: string; n: number }>(
        `SELECT p.title, s.key AS space_key, COUNT(*)::int AS n
         FROM revisions r JOIN pages p ON p.id = r.page_id JOIN spaces s ON s.id = p.space_id
         WHERE r.created_at >= $1::timestamptz AND p.deleted_at IS NULL AND s.archived_at IS NULL AND p.status = 'published'
         GROUP BY p.id, p.title, s.key ORDER BY n DESC, MAX(r.created_at) DESC, p.title LIMIT 5`,
        [sinceIso],
    );

    // 4. New comments.
    const comments = await db.one<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM comments c
         JOIN pages p ON p.id = c.page_id JOIN spaces s ON s.id = p.space_id
         WHERE c.created_at >= $1::timestamptz AND p.deleted_at IS NULL AND s.archived_at IS NULL`,
        [sinceIso],
    );

    const groups = [...bySpace.values()];
    const counts = {
        stale: groups.reduce((n, g) => n + g.stale.length, 0),
        dueSoon: groups.reduce((n, g) => n + g.soon.length, 0),
        openProposals: proposals.length,
        versions: Number(changeTotals?.versions ?? 0),
        comments: Number(comments?.n ?? 0),
    };

    const title = `WikiRazom: тижневий дайджест (${fmtDate(now)})`;
    const lines: string[] = [title, `Період: ${fmtDate(since)} – ${fmtDate(now)}`, ""];

    // Section 1: review deadlines.
    lines.push(`■ Перегляд сторінок: прострочено ${counts.stale}, найближчі 7 днів ${counts.dueSoon}`);
    if (spaceKeys.length === 0) lines.push("  Прострочених і найближчих переглядів немає.");
    let shown = 0;
    for (const key of spaceKeys) {
        const g = bySpace.get(key)!;
        lines.push(`  Простір «${g.name}» (${key})`);
        for (const item of [...g.stale, ...g.soon]) {
            if (shown >= LIST_LIMIT) break;
            shown++;
            const when = item.stale
                ? `прострочено на ${Math.max(1, Math.floor((nowMs - item.due) / DAY_MS))} дн.`
                : `до ${fmtDate(new Date(item.due))}`;
            lines.push(`    • ${item.title}: ${when}, власник: ${item.owner}`);
        }
    }
    const hidden = counts.stale + counts.dueSoon - shown;
    if (hidden > 0) lines.push(`  … ще ${hidden}`);
    lines.push("");

    // Section 2: proposals.
    lines.push(`■ Відкриті пропозиції: ${proposals.length} (найстаріші першими)`);
    if (proposals.length === 0) lines.push("  Немає пропозицій, що чекають на рев'ю.");
    for (const [i, p] of proposals.slice(0, LIST_LIMIT).entries()) {
        const agent = p.author_type === "agent";
        const label = p.kind === "edit" ? `зміна сторінки «${p.page_title ?? p.title}»` : `нова сторінка «${p.title}»`;
        const days = Math.floor((nowMs - toMs(p.created_at)) / DAY_MS);
        const age = days <= 0 ? "сьогодні" : `${days} дн. тому`;
        lines.push(`  ${i + 1}. ${agent ? "🤖 " : ""}${p.author_name}: ${label} (${p.space_key}), ${age}`);
    }
    if (proposals.length > LIST_LIMIT) lines.push(`  … ще ${proposals.length - LIST_LIMIT}`);
    lines.push("");

    // Section 3: changes.
    lines.push(`■ Зміни за тиждень: ${counts.versions} нових версій на ${Number(changeTotals?.pages ?? 0)} сторінках`);
    if (counts.versions === 0) lines.push("  Змін не було.");
    for (const s of changesBySpace) lines.push(`  ${s.space_key}: ${s.n}`);
    if (topPages.length) lines.push(`  Найчастіше змінювали: ${topPages.map((t) => `«${t.title}» (${t.n})`).join(", ")}`);
    lines.push("");

    // Section 4: comments.
    lines.push(`■ Нові коментарі: ${counts.comments}`);

    return {
        title,
        week: isoWeekKey(now),
        since: since.toISOString(),
        until: now.toISOString(),
        text: lines.join("\n"),
        counts,
    };
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

/** Splits text into parts of at most `max` UTF-16 units, at line breaks where possible, never inside a surrogate pair. */
export function splitForTelegram(text: string, max = TELEGRAM_PART): string[] {
    const parts: string[] = [];
    let cur = "";
    const push = (s: string): void => {
        if (cur && cur.length + 1 + s.length > max) {
            parts.push(cur);
            cur = s;
        } else {
            cur = cur ? `${cur}\n${s}` : s;
        }
    };
    for (const line of text.split("\n")) {
        if (line.length <= max) {
            push(line);
            continue;
        }
        for (let i = 0; i < line.length; ) {
            let end = Math.min(i + max, line.length);
            const last = line.charCodeAt(end - 1);
            if (end < line.length && last >= 0xd800 && last <= 0xdbff) end--;
            push(line.slice(i, end));
            i = end;
        }
    }
    if (cur || parts.length === 0) parts.push(cur);
    return parts;
}

/** Removes trailing "/" characters in one linear pass (a regex /\/+$/ retries from every slash and is quadratic). */
export function trimTrailingSlashes(s: string): string {
    let end = s.length;
    while (end > 0 && s.charCodeAt(end - 1) === 47 /* "/" */) end--;
    return s.slice(0, end);
}

async function sendTelegram(cfg: { token: string; chatId: string; apiBase?: string }, text: string, timeoutMs: number): Promise<void> {
    const base = trimTrailingSlashes(cfg.apiBase ?? "https://api.telegram.org");
    const redact = (s: string): string => s.split(cfg.token).join("***");
    try {
        for (const part of splitForTelegram(text)) {
            const res = await fetch(`${base}/bot${cfg.token}/sendMessage`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ chat_id: cfg.chatId, text: part, disable_web_page_preview: true }),
                signal: AbortSignal.timeout(timeoutMs),
            });
            const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
            if (!res.ok || !data?.ok) throw new Error(`Telegram: ${data?.description ?? `HTTP ${res.status}`}`);
        }
    } catch (err) {
        throw new Error(redact(err instanceof Error ? err.message : String(err)));
    }
}

// ---------------------------------------------------------------------------
// Digest service
// ---------------------------------------------------------------------------

export class Digest {
    constructor(
        private readonly db: Db,
        private readonly config: DigestConfig = {},
        private readonly clock: () => Date = () => new Date(),
    ) {}

    now(): Date {
        return this.clock();
    }

    channels(): DigestChannel[] {
        const out: DigestChannel[] = [];
        if (this.config.telegram) out.push("telegram");
        if (this.config.email) out.push("email");
        if (this.config.webhookUrl) out.push("webhook");
        return out;
    }

    /** The text that would be sent now. Admins only. */
    async preview(a: Actor): Promise<{ title: string; week: string; text: string; channels: DigestChannel[]; generatedAt: string }> {
        assertAdmin(a);
        const now = this.clock();
        const content = await buildDigest(this.db, now);
        return { title: content.title, week: content.week, text: content.text, channels: this.channels(), generatedAt: now.toISOString() };
    }

    /** Sends now, whatever the week's state. A manual send also marks the week, so the scheduler does not repeat it. */
    async send(a: Actor): Promise<DigestSendResult> {
        assertAdmin(a);
        if (this.channels().length === 0) {
            throw badRequest("Не налаштовано жодного каналу дайджесту (TELEGRAM_*, SMTP_* з DIGEST_TO або DIGEST_WEBHOOK_URL)");
        }
        return this.dispatch(this.clock(), "manual");
    }

    /**
     * Builds the digest and sends it to each channel. The week is written to settings before the first send,
     * so a crash in the middle never leads to a repeat for the same week.
     */
    async dispatch(now: Date, trigger: "manual" | "schedule", previous?: DigestState): Promise<DigestSendResult> {
        const content = await buildDigest(this.db, now);
        await setSetting(this.db, STATE_KEY, { week: content.week, startedAt: now.toISOString(), trigger, results: null });
        const results: ChannelResult[] = [];
        for (const channel of this.channels()) {
            if (previous) {
                const result = previous.results?.find(item => item.channel === channel);
                if (!result) continue;
                if (result.ok) {
                    results.push(result);
                    continue;
                }
            }
            try {
                await this.sendTo(channel, content);
                results.push({ channel, ok: true, error: null });
            } catch (err) {
                results.push({ channel, ok: false, error: err instanceof Error ? err.message : String(err) });
            }
        }
        const out: DigestSendResult = { week: content.week, sentAt: now.toISOString(), trigger, results };
        await setSetting(this.db, STATE_KEY, previous ? { ...out, retries: (previous.retries ?? 0) + 1 } : out);
        return out;
    }

    private async sendTo(channel: DigestChannel, content: DigestContent): Promise<void> {
        const timeoutMs = this.config.timeoutMs ?? 20_000;
        if (channel === "telegram" && this.config.telegram) {
            return sendTelegram(this.config.telegram, content.text, timeoutMs);
        }
        if (channel === "email" && this.config.email) {
            await sendMail(this.config.email.smtp, { to: this.config.email.to, subject: content.title, text: content.text });
            return;
        }
        if (channel === "webhook" && this.config.webhookUrl) {
            const res = await postBody(
                this.config.webhookUrl,
                { "content-type": "application/json", "user-agent": "wikirazom-digest/1" },
                JSON.stringify({ text: content.text }),
                { allowPrivate: this.config.allowPrivateWebhook ?? false, timeoutMs },
            );
            if (!res.ok) throw new Error(res.error ?? "помилка вебхука");
            return;
        }
        throw new Error(`канал ${channel} не налаштовано`);
    }
}

/**
 * Sends the digest once per ISO week, on the configured day from the configured hour. Checked once a minute.
 * Runs in one process, like the webhook dispatcher.
 */
export class DigestScheduler {
    private timer: NodeJS.Timeout | null = null;
    private busy = false;

    constructor(
        private readonly db: Db,
        private readonly digest: Digest,
        private readonly schedule: DigestSchedule,
        private readonly onError: (err: unknown) => void = (err) => console.error("[digest]", err),
    ) {}

    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => void this.tick().catch(this.onError), 60_000);
        this.timer.unref();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    /** Returns true when a digest was sent by this call. */
    async tick(now: Date = this.digest.now()): Promise<boolean> {
        if (this.busy || this.digest.channels().length === 0) return false;
        if (isoDay(now) !== this.schedule.day || now.getHours() < this.schedule.hour) return false;
        const week = isoWeekKey(now);
        this.busy = true;
        try {
            const state = await getSetting<DigestState>(this.db, STATE_KEY);
            if (state?.week === week) {
                // Невідомий результат після збою залишаємо для ручної перевірки.
                if (state.trigger !== "schedule" || !state.sentAt || !Array.isArray(state.results)) return false;
                const delay = RETRIES_MS[state.retries ?? 0];
                if (delay === undefined || !(now.getTime() - Date.parse(state.sentAt) >= delay)) return false;
                const configured = this.digest.channels();
                if (!state.results.some(result => result.ok === false && configured.includes(result.channel))) return false;
                await this.digest.dispatch(now, "schedule", state);
            } else {
                await this.digest.dispatch(now, "schedule");
            }
            return true;
        } finally {
            this.busy = false;
        }
    }
}

/**
 * Bridge to "Студія схем" (studio/): the diagram editor runs inside this process under /studio/.
 *
 * Identity and permissions come from the wiki, never from the studio:
 *  - humans: the wiki session cookie; agents: wiki agent tokens (Bearer wrz_...);
 *  - every studio project is linked to one wiki space (table studio_projects); the actor's level on that
 *    space decides access: read -> view, comment -> comments, propose -> agent proposals, edit -> changes;
 *  - projects are created only by the wiki (POST /api/spaces/:id/diagrams), which links each one to its space; no studio
 *    write creates a project, so a workspace admin's studio write cannot leave an unlinked one that no space lists;
 *  - unlinked projects (e.g. the studio's demo seed) are visible to workspace admins only;
 *  - a project in an archived space grants nothing to anyone, workspace admins included (permissions.ts rule 0);
 *  - studio logins, setup, SSO, users and tokens are disabled: they are managed in the wiki.
 */
import { createStudioThread } from "./studio-thread.js";
import { scanFile } from "./scanner.js";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { agentFromToken, agentPolicy, agentsEnabled, destroySession, sessionIdleHoursOf, sha256, userFromSession } from "./auth.js";
import type { Db } from "./db.js";
import { spaceLevels } from "./permissions.js";
import { type Actor, atLeast, isLevel, type Level } from "./types.js";
import { crossSiteWriteRefused, WRITE_METHODS } from "./origin.js";

const require = createRequire(import.meta.url);
const STUDIO_ROOT = fileURLToPath(new URL("../../studio/", import.meta.url));
export const STUDIO_PREFIX = "/studio";
const SESSION_COOKIE = "wrz_session";
/** Studio principal of wiki-initiated project creation (createProject below). No wiki user or token gets this id. */
const SYSTEM_ID = "wikirazom-system";

/** Endpoints owned by the wiki; the studio's own versions are switched off. */
const BLOCKED: RegExp[] = [
    /^\/api\/auth\/(login|setup|password|profile|oidc\/.*)$/,
    /^\/api\/admin\/(users|tokens)(\/.*)?$/,
];

/**
 * The wiki record that opened a principal: a session hash for people, agent id + token id for agents.
 * Re-checks look these records up again; raw tokens and cookies are never kept.
 */
interface WikiRef {
    session?: string;
    agentId?: string;
    tokenId?: string;
}

/** What the wiki says about the actor on every linked project. */
interface WikiAccess {
    actor: Actor;
    /** The actor's level on each linked project (none for projects it may not see). */
    levels: Map<string, Level>;
    /** Linked projects whose space is archived. Nothing is granted there, workspace admins included (permissions.ts rule 0). */
    archived: Set<string>;
}

interface StudioPrincipal {
    kind: "user" | "token";
    id: string;
    tokenId?: string;
    name: string;
    login?: string;
    role: "admin" | "editor" | "viewer";
    access: "all" | Set<string>;
    scope?: "read" | "write";
    rate?: number;
    rev?: number;
    wiki: WikiAccess;
    /** Allowlist of tool names from the wiki token; null = no tool restriction. */
    tools?: string[] | null;
    wikiRef?: WikiRef;
}

/** Studio tools that change a diagram, and tools that change comments. REST writes need one of these in a token's allowlist. */
export const EDIT_TOOLS = ["edit_diagram", "write_diagram", "revert_changeset"];
const COMMENT_TOOLS = ["add_comment", "resolve_comment"];
const toolsAllowWrite = (p: StudioPrincipal, comments: boolean): boolean =>
    p.kind !== "token" || !Array.isArray(p.tools) || p.tools.some((t) => (comments ? COMMENT_TOOLS : EDIT_TOOLS).includes(t));

type ProjectInfo = { name: string; desc: string; nodeCount: number; updatedAt: number | null; deleted: boolean } | null;

export interface StudioBridge {
    /** Handles a raw request whose URL starts with /studio. */
    handle(req: IncomingMessage, res: ServerResponse): void;
    /** Creates a studio project linked to a space (caller has already checked "edit" on the space). */
    createProject(spaceId: string, input: { name: string; desc?: string; text?: string }, createdBy: string | null): Promise<{ id: string }>;
    /** Basic info about projects (name, node count, update time) straight from the studio store. */
    projectInfo(projectId: string): Promise<ProjectInfo>;
    ready(): Promise<boolean>;
    /**
     * Ends the open change streams and the long polls now, without closing the studio. The wiki calls it before its http
     * server drains: a long poll can run for 25 s, and the drain waits for every open request.
     */
    endStreams(): void;
    close(): Promise<void>;
}

const parseCookies = (header: string | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const part of (header ?? "").split(";")) {
        const i = part.indexOf("=");
        if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
};

const bearer = (req: IncomingMessage): string | undefined => /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];

const asList = (v: unknown): string[] | null => {
    if (v === null || v === undefined) return null;
    const arr = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(arr) ? arr.map(String) : null;
};

/** The agent behind a token id, if the token is still usable (not revoked, not expired, agent not disabled). */
async function agentFromTokenId(db: Db, tokenId: string, agentId?: string): Promise<Actor | null> {
    // Refused while agents are switched off (security.agentsEnabled), the same as every other way in.
    if (!agentsEnabled(db)) return null;
    const row = await db.one<any>(
        `SELECT t.id, t.agent_id, t.space_ids, t.page_ids, t.max_level, t.tools, a.name AS agent_name
         FROM agent_tokens t JOIN agents a ON a.id = t.agent_id
         WHERE t.id = $1 AND t.revoked_at IS NULL AND NOT a.disabled
           AND (t.expires_at IS NULL OR t.expires_at > now())`,
        [tokenId],
    );
    if (!row || !isLevel(row.max_level) || (agentId !== undefined && row.agent_id !== agentId)) return null;
    return agentPolicy(db, {
        type: "agent",
        id: row.agent_id,
        name: row.agent_name,
        token: { id: row.id, spaceIds: asList(row.space_ids), pageIds: asList(row.page_ids), maxLevel: row.max_level, tools: asList(row.tools) },
    });
}

/** The person behind a session hash, if the session is still live and the account is not disabled. */
async function userFromSessionHash(db: Db, hash: string, userId: string): Promise<Actor | null> {
    const row = await db.one<any>(
        `SELECT u.id, u.name, u.email, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled
           AND ($2::int = 0 OR s.last_seen_at > now() - $2::int * interval '1 hour')`,
        [hash, sessionIdleHoursOf(db)],
    );
    if (!row || row.id !== userId) return null;
    return { type: "user", id: row.id, name: row.name, email: row.email, isAdmin: row.is_admin };
}

/** Base for the studio's own URL parsing: studio/app.js resolves every request target against a fixed origin the same way. */
const STUDIO_BASE = "http://studio.local";

/** The studio's view of a request target (path after /studio): WHATWG-normalised, or null when it does not parse ("//" alone). */
function studioTarget(inner: string): URL | null {
    try {
        return new URL(inner, STUDIO_BASE);
    } catch {
        return null;
    }
}

/** Linear-time: a trailing-slash regex backtracks quadratically on long runs of "/" that do not end the string. */
function trimTrailingSlashes(url: string): string {
    let end = url.length;
    while (end > 0 && url[end - 1] === "/") end--;
    return url.slice(0, end);
}

// Запити в одному циклі подій спільно читають лише прив’язки схем. Права завжди обчислюються окремо.
// Прибираємо очікування ДО відправлення SQL, щоб наступна подія не отримала старий знімок.
export function projectLinkReader(db: Pick<Db, "query">) {
    type Link = { project_id: string; space_id: string };
    let waiting: Promise<Link[]> | undefined;
    return () => {
        waiting ??= new Promise<Link[]>((resolve, reject) => {
            setImmediate(() => {
                waiting = undefined;
                try { resolve(db.query<Link>("SELECT project_id, space_id FROM studio_projects")); }
                catch (error) { reject(error); }
            });
        });
        return waiting;
    };
}

// Тільки API має доступ до БД вікі. Перевірка сесій та прав використовує той самий кеш у всіх режимах.
function wikiHost(db: Db) {
    const readLinks = projectLinkReader(db);
    /**
     * The actor's level on every linked project, and which of them sit in an archived space. One studio_projects read and
     * one batched space check: the cost is the same whatever the number of linked spaces (see spaceLevels).
     */
    async function accessFor(actor: Actor): Promise<Omit<WikiAccess, "actor">> {
        const rows = await readLinks();
        const spaces = await spaceLevels(db, actor, rows.map((r) => r.space_id));
        const levels = new Map<string, Level>();
        const archived = new Set<string>();
        for (const r of rows) {
            const s = spaces.get(r.space_id);
            levels.set(r.project_id, s?.level ?? "none");
            if (s?.archived) archived.add(r.project_id);
        }
        return { levels, archived };
    }

    return {
        accessFor,
        agent: (raw: string) => agentFromToken(db, raw),
        user: (cookie?: string) => userFromSession(db, cookie),
        logout: (cookie: string) => destroySession(db, cookie),
        revalidate: async (ref: WikiRef, id: string) => {
            if (ref.tokenId) return agentFromTokenId(db, ref.tokenId, ref.agentId);
            return ref.session ? userFromSessionHash(db, ref.session, id) : null;
        },
        needsImport: async () => !(await db.one("SELECT to_regclass('public.studio_state') AS existing"))?.existing,
        link: (id: string, spaceId: string, creator: string | null) =>
            db.query("INSERT INTO studio_projects (project_id, space_id, created_by) VALUES ($1, $2, $3)", [id, spaceId, creator]),
    };
}

export type StudioHost = ReturnType<typeof wikiHost>;
export interface StudioOptions {
    postgresUrl?: string;
    dataDir: string;
    publicUrl?: string;
    log?: Pick<Console, "log" | "error">;
}

export async function createStudio(opts: StudioOptions & { db: Db; isolated?: boolean }): Promise<StudioBridge> {
    const { db, isolated, ...options } = opts;
    const host = wikiHost(db);
    if (options.postgresUrl || isolated) return createStudioThread(options, host);
    return createStudioRuntime(options, host);
}

export async function createStudioRuntime(opts: StudioOptions, host: StudioHost, onDisconnect?: () => void): Promise<StudioBridge> {
    mkdirSync(opts.dataDir, { recursive: true });
    const { createApp } = require(STUDIO_ROOT + "app.js");
    const { projectOf, SEG } = require(STUDIO_ROOT + "lib/util.js");
    const env = { ...process.env, PUBLIC_URL: trimTrailingSlashes(opts.publicUrl ?? "") + STUDIO_PREFIX, STUDIO_PASSWORD: "", API_TOKENS: "", OIDC_CLIENT_ID: "" };
    const needsImport = opts.postgresUrl && await host.needsImport();
    const store = opts.postgresUrl ? new (require(STUDIO_ROOT + "lib/pg-store.js").PgStore)(opts.dataDir, opts.postgresUrl, needsImport, onDisconnect) : undefined;
    const studio = createApp({ scanFile, store, wikiManaged: true, dataDir: opts.dataDir, env, log: opts.log ?? console });
    const auth = studio.auth;
    const handler = studio.server.listeners("request")[0] as (req: IncomingMessage, res: ServerResponse) => void;

    /** Names in the studio (comments, presence, history) come from its user/token directory; mirror wiki identities there. */
    function mirror(p: StudioPrincipal): void {
        if (p.kind === "user") {
            const cur = auth.db.users[p.id];
            if (!cur || cur.name !== p.name || cur.role !== p.role) {
                auth.db.users[p.id] = { ...(cur ?? {}), id: p.id, login: p.login, name: p.name, role: p.role, access: "all", provider: "wikirazom", createdAt: cur?.createdAt ?? Date.now() };
                auth.save();
            }
        } else if (!auth.db.tokens[p.id] || auth.db.tokens[p.id].name !== p.name) {
            // An unmatchable hash: this entry only provides a display name, it can never authenticate.
            auth.db.tokens[p.id] = { id: p.id, name: p.name, prefix: "wrz_…", scope: p.scope, projects: null, hash: "wikirazom:" + randomBytes(16).toString("hex"), createdAt: Date.now(), createdBy: "WikiRazom" };
            auth.save();
        }
    }

    /** Principal for an actor the wiki has just authenticated. */
    function principalOf(actor: Actor, access: Omit<WikiAccess, "actor">, ref: WikiRef): StudioPrincipal {
        const readable = new Set([...access.levels].filter(([, l]) => atLeast(l, "read")).map(([pid]) => pid));
        const wiki: WikiAccess = { actor, levels: access.levels, archived: access.archived };
        if (actor.type === "user") {
            return { kind: "user", id: actor.id, name: actor.name, login: actor.email, role: actor.isAdmin ? "admin" : "editor", access: actor.isAdmin ? "all" : readable, rev: auth.rev, wiki, wikiRef: ref };
        }
        // The wiki token's maxLevel caps writes; its tool allowlist (null = all) also gates the studio's own tools.
        const writes = atLeast(actor.token?.maxLevel ?? "read", "comment");
        return { kind: "token", id: actor.token?.id ?? actor.id, tokenId: actor.token?.id, name: actor.name, role: writes ? "editor" : "viewer", access: readable, scope: writes ? "write" : "read", rate: 240, rev: auth.rev, wiki, tools: actor.token?.tools?.filter(t => t.startsWith("studio.")).map(t => t.slice(7)) ?? null, wikiRef: ref };
    }

    async function principalFor(req: IncomingMessage): Promise<StudioPrincipal | null> {
        const raw = bearer(req);
        const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        const actor = raw ? await host.agent(raw) : await host.user(cookie);
        if (!actor) return null;
        const access = await host.accessFor(actor);
        const ref: WikiRef = actor.type === "user" ? { session: sha256(cookie ?? "") } : { agentId: actor.id, tokenId: actor.token?.id };
        const p = principalOf(actor, access, ref);
        mirror(p);
        return p;
    }

    const levelOf = (p: StudioPrincipal, pid: string): Level => p.wiki.levels.get(pid) ?? "none";
    const archivedHere = (p: StudioPrincipal, pid: string): boolean => p.wiki?.archived.has(pid) === true;
    /**
     * Workspace admins reach every project except a linked one in an archived space. Unlinked projects (the studio's demo seed)
     * are not in any space, so admins keep them. This matches permissions.ts: an archived space grants nothing, reads included.
     */
    const adminHere = (p: StudioPrincipal, pid: string | undefined | null): boolean => p.role === "admin" && !(pid && archivedHere(p, pid));
    const need = (mode: string): Level => (mode === "propose" ? "propose" : mode === "comment" ? "comment" : "edit");

    // ---- permission overrides (all studio checks funnel through these) ----
    // /api/health reports it: the studio's client then leaves project creation to the wiki (spaces decide the link)
    auth.hostedInWiki = true;
    auth.authenticate = (req: IncomingMessage) => principalFor(req);
    auth.hasAccess = (p: StudioPrincipal, pid: string) => adminHere(p, pid) || atLeast(levelOf(p, pid), "read");
    auth.canWriteProject = (p: StudioPrincipal, pid: string, mode = "write") =>
        !!p && (adminHere(p, pid) || (toolsAllowWrite(p, mode === "comment") && atLeast(levelOf(p, pid), need(mode))));
    // Only the wiki's own creation (createProject below) may add a project: it is the one path that also links it to a space.
    auth.canCreateProject = (p: StudioPrincipal) => !!p && p.kind === "user" && p.id === SYSTEM_ID;
    auth.can = (p: StudioPrincipal, action: string, col: string, id?: string) => {
        if (!p) return false;
        if (col === "templates") return p.role === "admin" || p.kind === "user";
        if (col === "projects" && !id && action !== "write") return true;
        const pid = projectOf(col, id);
        if (p.role === "admin") return adminHere(p, pid);
        if (!pid) return false;
        if (action !== "write") return atLeast(levelOf(p, pid), "read");
        const comments = /\/(comments|votes)$/.test(col);
        // REST writes obey the token's tool allowlist as the MCP tools do: a token that names no matching studio tool cannot write.
        return toolsAllowWrite(p, comments) && atLeast(levelOf(p, pid), comments ? "comment" : "edit");
    };

    /**
     * Re-derives an open stream's rights from the wiki, on every sweep and before each delivery (see realtime.js).
     * Looks up the same session (by hash) or the same token (by id), never a raw token. It does not read `wiki`
     * from the principal, so a principal rebuilt by the studio's own refresh (which has no `wiki`) is handled too.
     * Resolves to the fresh principal, or null when the identity is gone: logout, disabled user, revoked or expired token.
     */
    auth.revalidate = async (p: StudioPrincipal | undefined): Promise<StudioPrincipal | null> => {
        if (!p) return null;
        const ref: WikiRef | undefined = p.wikiRef ?? (p.kind === "token" && p.tokenId ? { tokenId: p.tokenId } : undefined);
        if (!ref) return null;
        const actor = await host.revalidate(ref, p.id);
        if (!actor) return null;
        return principalOf(actor, await host.accessFor(actor), ref);
    };
    // Wiki grants can change without a studio event: re-check every open stream every few seconds.
    const sweeper = setInterval(() => studio.hub?.recheck?.(), 5000);
    sweeper.unref?.();

    await studio.init();

    function handle(req: IncomingMessage, res: ServerResponse): void {
        const url = req.url ?? "/";
        // Every studio response is no-sniff; the studio's own writeHead calls add their headers on top of this one.
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (url === STUDIO_PREFIX || url.startsWith(STUDIO_PREFIX + "?")) {
            res.writeHead(302, { Location: STUDIO_PREFIX + "/" + url.slice(STUDIO_PREFIX.length) });
            res.end();
            return;
        }
        const inner = url.slice(STUDIO_PREFIX.length) || "/";
        // The studio routes on the WHATWG-normalised path (studio/app.js: new URL(req.url).pathname), which resolves dot
        // segments, %2e, backslashes and a leading "//host". Every guard below reads that same path, never the raw one.
        const target = studioTarget(inner);
        if (!target) {
            res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: "Некоректний шлях" }));
            return;
        }
        const path = target.pathname;
        if (BLOCKED.some((re) => re.test(path))) {
            res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: "Облікові записи й токени керуються в WikiRazom" }));
            return;
        }
        void (async () => {
            const cookies = parseCookies(req.headers.cookie);
            // CSRF (origin.ts), strict: a write that the wiki session cookie authenticates must name this site in
            // Origin or Referer. Runs before the logout branch, so a forged logout is refused as well. Bearer requests are exempt;
            // a Basic header does not stop the cookie fallback, so it is checked the same way.
            if (!bearer(req) && cookies[SESSION_COOKIE] && WRITE_METHODS.includes(req.method ?? "") && crossSiteWriteRefused(req.headers, true)) {
                res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ error: "Заборонено: запит з іншого сайту" }));
                return;
            }
            if (path === "/api/auth/logout" && req.method === "POST") {
                if (cookies[SESSION_COOKIE]) await host.logout(cookies[SESSION_COOKIE]);
                studio.hub?.recheck?.(); // streams opened with this session close now, not at the next sweep
                res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
                res.end(JSON.stringify({ ok: true }));
                return;
            }
            // The editor page itself: without a wiki session go to the wiki login and come back.
            if (req.method === "GET" && (path === "/" || path === "/index.html") && !bearer(req)) {
                const who = await host.user(cookies[SESSION_COOKIE]);
                if (!who) {
                    res.writeHead(302, { Location: "/login?next=" + encodeURIComponent(STUDIO_PREFIX + "/"), "Cache-Control": "no-store" });
                    res.end();
                    return;
                }
            }
            // Attachment node reference: the same plain-id rule that importFile applies (studio/lib/files.js save takes it unchecked).
            if (req.method === "POST" && /^\/api\/files\/[^/]+$/.test(path)) {
                const node = target.searchParams.get("node");
                if (node && !SEG.test(node)) {
                    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ error: "Некоректний блок для вкладення" }));
                    return;
                }
            }
            // Hand the studio exactly the target the guards checked, so its router and the guards cannot disagree.
            req.url = path + target.search;
            handler(req, res);
        })().catch((err) => {
            (opts.log ?? console).error("[studio] bridge error", err);
            if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Внутрішня помилка" }));
        });
    }

    /** Internal principal used only for wiki-initiated project creation. */
    const system = (): StudioPrincipal => ({
        kind: "user",
        id: SYSTEM_ID,
        name: "WikiRazom",
        role: "admin",
        access: "all",
        rev: auth.rev,
        wiki: { actor: { type: "user", id: SYSTEM_ID, name: "WikiRazom", email: "", isAdmin: true }, levels: new Map(), archived: new Set() },
    });

    async function createProject(spaceId: string, input: { name: string; desc?: string; text?: string }, createdBy: string | null): Promise<{ id: string }> {
        const [status, out] = await studio.mcp.handle({ ...system(), wikiLink: { spaceId, createdBy } }, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "create_project", arguments: { name: input.name, desc: input.desc ?? "", ...(input.text ? { text: input.text } : {}) } },
        });
        const result = out?.result;
        const text: string = result?.content?.[0]?.text ?? "";
        if (status !== 200 || result?.isError) throw new Error("Студія не створила схему: " + text);
        const id = JSON.parse(text).id as string;
        if (!store) await host.link(id, spaceId, createdBy);
        return { id };
    }

    async function projectInfo(projectId: string) {
        const p = studio.store.get("projects", projectId);
        if (!p) return null;
        return { name: String(p.name ?? ""), desc: String(p.desc ?? ""), nodeCount: studio.store.count(`projects/${projectId}/nodes`), updatedAt: p.updatedAt ?? null, deleted: !!p.deletedAt };
    }

    return {
        handle,
        createProject,
        projectInfo,
        ready: async () => !store || store.call("probe") === true,
        endStreams: () => studio.endStreams(),
        close: async () => {
            clearInterval(sweeper);
            await studio.close();
        },
    };
}

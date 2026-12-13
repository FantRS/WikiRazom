import { flushSearchIndex } from "../src/search/indexer.js";
import type { FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import { retrieveForAsk, askMessages } from "../src/ai.js";
import type { PageDto, Services, SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

// Agent invisibility. An agent must not be able to tell that a hidden thing exists: not from a body, a title, an id,
// a count, a suggestion, an error text or a status code. Every surface is driven with the agent's own token and the
// output is scanned for canaries: unique strings planted in hidden spaces and pages. Each it() asserts the SECURE
// behaviour. Failing tests are leaks to be routed to the owners; do not weaken the assertions.
//
// Fixture (agent = "reader", grants as listed):
//   A  space read            A/a1 (visible), A/a1/a1child (visible), A/avault (explicit none: hidden)
//   B  space edit            B/b1 (visible, editable)
//   C  no space grant        C/c_shared (page read: visible), C/c_other (hidden)
//   D  space read            D/d_open (visible), D/d_secret (explicit none: hidden),
//                            D/d_secret/d_secret_open (page read re-grant: visible),
//                            D/d_secret/d_secret_hidden (inherits none: hidden)
//   E  no grants at all      E/e1 (hidden; the whole space is hidden)

let db: Db;
let svc: Services;
let admin: Actor;
let app: FastifyInstance;
let baseUrl: string;
let seq = 0;
const clients: Client[] = [];

const rnd = (n: number): string => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("");
/** A lowercase ascii token, unique per run: safe as a canary and as a search word. */
const tag = (): string => `xq${rnd(7)}${(++seq).toString(36)}`;
const spaceKey = (): string => `VZ${rnd(4)}`.toUpperCase();

interface Fixture {
    tagA: string;
    sa: SpaceDto;
    sb: SpaceDto;
    sc: SpaceDto;
    sd: SpaceDto;
    se: SpaceDto;
    a1: PageDto;
    a1child: PageDto;
    avault: PageDto;
    b1: PageDto;
    cShared: PageDto;
    cOther: PageDto;
    dOpen: PageDto;
    dSecret: PageDto;
    dSecretOpen: PageDto;
    dSecretHidden: PageDto;
    e1: PageDto;
    reader: { id: string; token: string; grantIds: Record<string, string> };
    /** Canary strings that must never reach the reader. */
    canaries: string[];
    /** Visible page ids of the reader (for count checks). */
    visible: string[];
    proposalVisibleId: string;
    proposalHiddenId: string;
    attachmentHiddenId: string;
    attachmentVisibleId: string;
    hiddenCommentId: string;
}

let F: Fixture;

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        "admin-vis@test.local",
        "Адмін",
        await hashPassword("admin-pass-123"),
    ]);
    admin = { type: "user", id, name: "Адмін", email: "admin-vis@test.local", isAdmin: true };
    app = await buildApp({ db });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    F = await buildFixture();
}, 120_000);

afterAll(async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await app?.close();
    await db?.close();
});

// ---- fixtures ----------------------------------------------------------------

async function buildFixture(): Promise<Fixture> {
    const t = tag();
    const sa = await svc.createSpace(admin, { key: spaceKey(), name: `Простір A ${t}`, description: "Видимий простір A" });
    const sb = await svc.createSpace(admin, { key: spaceKey(), name: `Простір B ${t}`, description: "Видимий простір B" });
    const sc = await svc.createSpace(admin, { key: spaceKey(), name: `Простір C ${t}`, description: "Простір C" });
    const sd = await svc.createSpace(admin, { key: spaceKey(), name: `Простір D ${t}`, description: "Простір D" });
    const se = await svc.createSpace(admin, { key: spaceKey(), name: `Простір E ${t}`, description: `E-DESC ${t}` });

    const body = (label: string) => `Текст ${label} ${t} зміст сторінки загальний термін.`;
    const a1 = await svc.createPage(admin, { spaceId: sa.id, title: `Публічна a1 ${t}`, contentMd: body("a1") });
    const a1child = await svc.createPage(admin, { spaceId: sa.id, parentId: a1.id, title: `Публічна дочірня ${t}`, contentMd: body("a1child") });
    const avault = await svc.createPage(admin, { spaceId: sa.id, title: `Сейф A ${t}`, contentMd: `SEKRET-A ${t} таємний вміст загальний термін` });
    const b1 = await svc.createPage(admin, { spaceId: sb.id, title: `Публічна b1 ${t}`, contentMd: body("b1") });
    const cShared = await svc.createPage(admin, { spaceId: sc.id, title: `Спільна c ${t}`, contentMd: body("cShared") });
    const cOther = await svc.createPage(admin, { spaceId: sc.id, title: `Прихована c ${t}`, contentMd: `SEKRET-C ${t} таємний вміст загальний термін` });
    const dOpen = await svc.createPage(admin, { spaceId: sd.id, title: `Відкрита d ${t}`, contentMd: body("dOpen") });
    const dSecret = await svc.createPage(admin, { spaceId: sd.id, title: `Секрет d ${t}`, contentMd: `SEKRET-D ${t} таємний вміст загальний термін` });
    const dSecretOpen = await svc.createPage(admin, { spaceId: sd.id, parentId: dSecret.id, title: `Відкрита під секретом ${t}`, contentMd: body("dSecretOpen") });
    const dSecretHidden = await svc.createPage(admin, { spaceId: sd.id, parentId: dSecret.id, title: `Прихована під секретом ${t}`, contentMd: `SEKRET-DH ${t} таємний вміст загальний термін` });
    const e1 = await svc.createPage(admin, { spaceId: se.id, title: `Сторінка E ${t}`, contentMd: `SEKRET-E ${t} таємний вміст загальний термін` });

    // Agent and grants.
    const ag = await svc.createAgent(admin, { name: `reader-${t}` });
    const { token } = await svc.createToken(admin, ag.id, { name: "main", maxLevel: "edit", spaceIds: null, pageIds: null, tools: null });
    const reader = { id: ag.id, token, grantIds: {} as Record<string, string> };
    const grant = async (key: string, resourceType: "space" | "page", resourceId: string, level: Level) => {
        const g = await svc.setGrant(admin, { resourceType, resourceId, principalType: "agent", principalId: ag.id, level });
        reader.grantIds[key] = g.id;
    };
    await grant("spaceA", "space", sa.id, "read");
    await grant("spaceB", "space", sb.id, "edit");
    await grant("cShared", "page", cShared.id, "read");
    await grant("spaceD", "space", sd.id, "read");
    await grant("dSecret", "page", dSecret.id, "none");
    await grant("dSecretOpen", "page", dSecretOpen.id, "read");
    await grant("avault", "page", avault.id, "none");

    // Content that hidden things carry: comments, attachments, revisions, proposals.
    const hiddenComment = await svc.addComment(admin, dSecret.id, `SEKRET-COMMENT ${t}`);
    await svc.addComment(admin, avault.id, `SEKRET-COMMENT-A ${t}`);
    await svc.addComment(admin, dOpen.id, `Публічний коментар ${t}`);
    const hiddenAtt = await svc.uploadAttachment(admin, dSecret.id, { fileName: `SEKRET-FILE-${t}.txt`, mimeType: "text/plain", data: new TextEncoder().encode(`SEKRET-BYTES ${t}`) });
    const visibleAtt = await svc.uploadAttachment(admin, dSecretOpen.id, { fileName: `open-${t}.txt`, mimeType: "text/plain", data: new TextEncoder().encode("open") });
    await svc.updatePage(admin, dSecret.id, { baseVersion: dSecret.version, contentMd: `SEKRET-D2 ${t} ще таємніше`, message: `SEKRET-MSG ${t}` });
    const hiddenProposal = await svc.createProposal(admin, { kind: "edit", pageId: dSecret.id, baseVersion: dSecret.version + 1, contentMd: `SEKRET-PROP ${t} пропозиція`, rationale: `SEKRET-RATIONALE ${t}`, title: `SEKRET-PTITLE ${t}` });
    const visibleProposal = await svc.createProposal(admin, { kind: "edit", pageId: dOpen.id, baseVersion: dOpen.version, contentMd: `Публічна пропозиція ${t}`, rationale: `Публічне обґрунтування ${t}` });

    // Every page is stale, so the stale counts are non-trivial.
    await db.query(
        "UPDATE pages SET review_interval_days = 1, verified_at = now() - interval '10 days' WHERE space_id = ANY($1::text[])",
        [[sa.id, sb.id, sc.id, sd.id, se.id]],
    );

    const visible = [a1.id, a1child.id, b1.id, cShared.id, dOpen.id, dSecretOpen.id];
    const canaries = [
        `SEKRET-A ${t}`,
        `SEKRET-C ${t}`,
        `SEKRET-D ${t}`,
        `SEKRET-DH ${t}`,
        `SEKRET-E ${t}`,
        `SEKRET-COMMENT ${t}`,
        `SEKRET-COMMENT-A ${t}`,
        `SEKRET-FILE-${t}`,
        `SEKRET-BYTES ${t}`,
        `SEKRET-MSG ${t}`,
        `SEKRET-PROP ${t}`,
        `SEKRET-PTITLE ${t}`,
        `SEKRET-RATIONALE ${t}`,
        `SEKRET-D2 ${t}`,
        `Сейф A ${t}`,
        `Прихована c ${t}`,
        `Секрет d ${t}`,
        `Прихована під секретом ${t}`,
        `Сторінка E ${t}`,
        `Простір E ${t}`,
        `E-DESC ${t}`,
        se.key,
        ...[avault, cOther, dSecret, dSecretHidden, e1].map((p) => p.id),
        se.id,
    ];
    return {
        tagA: t,
        sa,
        sb,
        sc,
        sd,
        se,
        a1,
        a1child,
        avault,
        b1,
        cShared,
        cOther,
        dOpen,
        dSecret,
        dSecretOpen,
        dSecretHidden,
        e1,
        reader,
        canaries,
        visible,
        proposalVisibleId: visibleProposal.id,
        proposalHiddenId: hiddenProposal.id,
        attachmentHiddenId: hiddenAtt.id,
        attachmentVisibleId: visibleAtt.id,
        hiddenCommentId: hiddenComment.id,
    };
}

// ---- helpers -----------------------------------------------------------------

async function readerActor(): Promise<Actor> {
    const a = await agentFromToken(db, F.reader.token);
    if (!a) throw new Error("reader token did not resolve");
    return a;
}

async function rest(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, token: string | null, payload?: unknown): Promise<{ status: number; body: string }> {
    const res = await app.inject({
        method,
        url,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: payload as object | undefined,
    });
    return { status: res.statusCode, body: res.body };
}

/** The response with every given id replaced by a placeholder: a hidden id and a missing id must read the same. */
const scrub = (text: string, ids: string[]): string => ids.reduce((s, id) => s.split(id).join("<ID>"), text);

/** A hidden id and a missing id must produce the same status and the same body once the ids are scrubbed. */
function expectSameAnswer(hidden: { status: number; body: string }, missing: { status: number; body: string }, hiddenId: string, missingId: string, label: string): void {
    expect(hidden.status, label).toBe(missing.status);
    expect(scrub(hidden.body, [hiddenId]), label).toBe(scrub(missing.body, [missingId]));
}

function leaks(blob: string): string[] {
    return F.canaries.filter((c) => blob.includes(c));
}

const missingId = (): string => newId();

async function connect(token: string): Promise<Client> {
    const client = new Client({ name: "vis-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", baseUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    clients.push(client);
    return client;
}

const textOf = (result: unknown): string =>
    (((result as { content?: { text?: string }[] }).content) ?? []).map((c) => c.text ?? "").join("\n");

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean };
    return { isError: r.isError === true, text: textOf(r) };
}

// ---- REST: spaces, tree, pages --------------------------------------------------

describe("REST: listing and counts", () => {
    it("GET /api/spaces lists only spaces with something the reader can see, and no canary", async () => {
        const res = await rest("GET", "/api/spaces", F.reader.token);
        expect(res.status).toBe(200);
        const spaces = JSON.parse(res.body) as SpaceDto[];
        const keys = spaces.map((s) => s.key);
        expect(keys).not.toContain(F.se.key);
        expect(keys).toEqual(expect.arrayContaining([F.sa.key, F.sb.key, F.sc.key, F.sd.key]));
        expect(leaks(res.body)).toEqual([]);
    });

    it("pageCount counts only the pages this reader can read", async () => {
        const spaces = JSON.parse((await rest("GET", "/api/spaces", F.reader.token)).body) as SpaceDto[];
        const count = (s: SpaceDto) => spaces.find((x) => x.id === s.id)?.pageCount;
        expect(count(F.sa)).toBe(2); // a1, a1child; avault is explicitly none
        expect(count(F.sb)).toBe(1); // b1
        expect(count(F.sc)).toBe(1); // cShared only
        expect(count(F.sd)).toBe(2); // dOpen, dSecretOpen
    });

    it("a space with nothing visible answers exactly like a missing space (by id)", async () => {
        const m = missingId();
        const hidden = await rest("GET", `/api/spaces/${F.se.id}`, F.reader.token);
        const missing = await rest("GET", `/api/spaces/${m}`, F.reader.token);
        expect(hidden.status).toBe(404);
        expectSameAnswer(hidden, missing, F.se.id, m, "space by id");
        expect(leaks(hidden.body)).toEqual([]);
    });

    it("a space with nothing visible answers exactly like a missing key (by key)", async () => {
        const byKey = await rest("GET", `/api/spaces/${F.se.key}`, F.reader.token);
        const missing = await rest("GET", "/api/spaces/NOSUCHKEYZZ", F.reader.token);
        expect(byKey.status).toBe(404);
        expectSameAnswer(byKey, missing, F.se.key, "NOSUCHKEYZZ", "space by key");
        expect(leaks(byKey.body)).toEqual([]);
    });

    it("the tree of a space the reader cannot see answers exactly like a missing space", async () => {
        const m = missingId();
        const hidden = await rest("GET", `/api/spaces/${F.se.id}/tree`, F.reader.token);
        const missing = await rest("GET", `/api/spaces/${m}/tree`, F.reader.token);
        expectSameAnswer(hidden, missing, F.se.id, m, "tree of hidden space");
        expect(leaks(hidden.body)).toEqual([]);
    });

    it("the tree of a space lists only readable pages and no hidden title or id", async () => {
        const d = await rest("GET", `/api/spaces/${F.sd.id}/tree`, F.reader.token);
        const titles = (JSON.parse(d.body) as { title: string }[]).map((n) => n.title);
        expect(titles).toEqual(expect.arrayContaining([F.dOpen.title, F.dSecretOpen.title]));
        expect(titles).not.toContain(F.dSecret.title);
        expect(titles).not.toContain(F.dSecretHidden.title);
        expect(leaks(d.body)).toEqual([]);

        const c = await rest("GET", `/api/spaces/${F.sc.id}/tree`, F.reader.token);
        expect(JSON.parse(c.body).map((n: { id: string }) => n.id)).toEqual([F.cShared.id]);
        expect(leaks(c.body)).toEqual([]);
    });

    it("a hidden page answers 404 with a body identical to a missing page", async () => {
        for (const hidden of [F.cOther, F.avault, F.dSecret, F.dSecretHidden, F.e1]) {
            const h = await rest("GET", `/api/pages/${hidden.id}`, F.reader.token);
            const m = missingId();
            expect(h.status, hidden.title).toBe(404);
            expectSameAnswer(h, await rest("GET", `/api/pages/${m}`, F.reader.token), hidden.id, m, hidden.title);
            expect(leaks(h.body), hidden.title).toEqual([]);
        }
    });

    it("breadcrumbs of a visible page under a hidden ancestor omit the hidden ancestor", async () => {
        const res = await rest("GET", `/api/pages/${F.dSecretOpen.id}`, F.reader.token);
        expect(res.status).toBe(200);
        const page = JSON.parse(res.body) as PageDto;
        expect(page.breadcrumbs.map((b) => b.id)).not.toContain(F.dSecret.id);
        expect(page.breadcrumbs.map((b) => b.title)).not.toContain(F.dSecret.title);
        expect(leaks(res.body)).toEqual([]);
    });

    it("the parent id of a visible page under a hidden parent does not point at the hidden page", async () => {
        const res = await rest("GET", `/api/pages/${F.dSecretOpen.id}`, F.reader.token);
        const page = JSON.parse(res.body) as PageDto;
        expect(page.parentId).not.toBe(F.dSecret.id);
    });

    it("a visible page's body and metadata carry no canary", async () => {
        for (const p of [F.a1, F.a1child, F.b1, F.cShared, F.dOpen, F.dSecretOpen]) {
            const res = await rest("GET", `/api/pages/${p.id}`, F.reader.token);
            expect(res.status, p.title).toBe(200);
            expect(leaks(res.body), p.title).toEqual([]);
        }
    });

    it("the stale count and list count only pages the reader can read", async () => {
        const count = JSON.parse((await rest("GET", "/api/stale/count", F.reader.token)).body) as { count: number };
        expect(count.count).toBe(F.visible.length);
        const list = await rest("GET", "/api/stale", F.reader.token);
        expect(leaks(list.body)).toEqual([]);
    });

    it("export of a space the reader cannot see is refused, and export of a partly visible space has no hidden page", async () => {
        const hidden = await rest("GET", `/api/spaces/${F.se.id}/export`, F.reader.token);
        expect(hidden.status).toBe(404);
        expect(leaks(hidden.body)).toEqual([]);
        const partly = await rest("GET", `/api/spaces/${F.sd.id}/export`, F.reader.token);
        expect(partly.status).toBe(200);
        expect(leaks(partly.body)).toEqual([]);
    });
});

describe("REST: revisions, comments, attachments, proposals", () => {
    it("revisions, diff and comments of a hidden page answer 404 identical to a missing page", async () => {
        const urls = [
            (id: string) => `/api/pages/${id}/revisions`,
            (id: string) => `/api/pages/${id}/diff?from=1&to=2`,
            (id: string) => `/api/pages/${id}/comments`,
            (id: string) => `/api/pages/${id}/comments/count`,
            (id: string) => `/api/pages/${id}/attachments`,
        ];
        for (const u of urls) {
            const h = await rest("GET", u(F.dSecret.id), F.reader.token);
            const m = missingId();
            expect(h.status, u("x")).toBe(404);
            expectSameAnswer(h, await rest("GET", u(m), F.reader.token), F.dSecret.id, m, u("x"));
            expect(leaks(h.body), u("x")).toEqual([]);
        }
    });

    it("a hidden attachment downloads as 404, same as a missing one", async () => {
        const h = await rest("GET", `/api/attachments/${F.attachmentHiddenId}`, F.reader.token);
        const m = missingId();
        expect(h.status).toBe(404);
        expectSameAnswer(h, await rest("GET", `/api/attachments/${m}`, F.reader.token), F.attachmentHiddenId, m, "attachment");
        expect(leaks(h.body)).toEqual([]);
    });

    it("the attachment list of the visible page shows only its own files", async () => {
        const res = await rest("GET", `/api/pages/${F.dSecretOpen.id}/attachments`, F.reader.token);
        expect(res.status).toBe(200);
        expect(leaks(res.body)).toEqual([]);
    });

    it("the proposal list and count contain the visible proposal and no hidden one", async () => {
        const list = await rest("GET", "/api/proposals", F.reader.token);
        expect(list.status).toBe(200);
        expect(leaks(list.body)).toEqual([]);
        expect(list.body).not.toContain(F.proposalHiddenId);
        const count = await rest("GET", `/api/proposals/count?spaceId=${F.sd.id}`, F.reader.token);
        expect((JSON.parse(count.body) as { count: number }).count).toBe(1);
    });

    it("a hidden proposal answers 404 identical to a missing one", async () => {
        const h = await rest("GET", `/api/proposals/${F.proposalHiddenId}`, F.reader.token);
        const m = missingId();
        expect(h.status).toBe(404);
        expectSameAnswer(h, await rest("GET", `/api/proposals/${m}`, F.reader.token), F.proposalHiddenId, m, "proposal");
        expect(leaks(h.body)).toEqual([]);
    });

    it("the visible proposal is readable and carries no hidden page", async () => {
        const res = await rest("GET", `/api/proposals/${F.proposalVisibleId}`, F.reader.token);
        expect(res.status).toBe(200);
        expect(leaks(res.body)).toEqual([]);
    });
});

describe("REST: search", () => {
    it("search for a canary word returns zero hits and zero total", async () => {
        await flushSearchIndex();
        const res = await rest("GET", `/api/search?q=${encodeURIComponent(`секрет`)}`, F.reader.token);
        expect(res.status).toBe(200);
        expect(leaks(res.body)).toEqual([]);
        // "таємний" is in hidden bodies only. Visible titles carry the run tag, so the tag is not a probe for hidden content.
        await flushSearchIndex();
        const byWord = await rest("GET", `/api/search?q=${encodeURIComponent("таємний")}`, F.reader.token);
        expect(JSON.parse(byWord.body)).toEqual([]);
        await flushSearchIndex();
        const meta = await rest("GET", `/api/search?meta=1&q=${encodeURIComponent("таємний")}`, F.reader.token);
        const parsed = JSON.parse(meta.body) as { hits: unknown[]; total: number };
        expect(parsed.hits).toEqual([]);
        expect(parsed.total).toBe(0);
    });

    it("a misspelled query does not suggest a hidden word", async () => {
        // "таємни" is a typo of a word that exists only in hidden pages: the suggestion must not reveal that word.
        await flushSearchIndex();
        const res = await rest("GET", `/api/search?meta=1&q=${encodeURIComponent("таємни")}`, F.reader.token);
        expect(res.status).toBe(200);
        expect(leaks(res.body)).toEqual([]);
        const parsed = JSON.parse(res.body) as { suggestion: string | null };
        expect(parsed.suggestion ?? "").not.toContain("таємний");
    });

    it("the total of a search counts readable matches only", async () => {
        await flushSearchIndex();
        const common = await svc.searchDetailed(admin, "загальний термін", { limit: 50 });
        await flushSearchIndex();
        const mine = await svc.searchDetailed(await readerActor(), "загальний термін", { limit: 50 });
        expect(mine.total).toBeLessThan(common.total);
        expect(mine.hits.every((h) => F.visible.includes(h.pageId))).toBe(true);
        expect(leaks(JSON.stringify(mine))).toEqual([]);
    });
});

// ---- MCP ----------------------------------------------------------------------

describe("MCP: every read tool", () => {
    it("hidden and missing ids get the same error text", async () => {
        const client = await connect(F.reader.token);
        const probes: { name: string; args: (id: string) => Record<string, unknown> }[] = [
            { name: "read_page", args: (id) => ({ pageId: id }) },
            { name: "get_page_history", args: (id) => ({ pageId: id }) },
            { name: "list_comments", args: (id) => ({ pageId: id }) },
            { name: "list_attachments", args: (id) => ({ pageId: id }) },
            { name: "list_proposals", args: (id) => ({ pageId: id }) },
            { name: "get_outline", args: (id) => ({ pageId: id }) },
            { name: "read_section", args: (id) => ({ pageId: id, section: "x" }) },
            { name: "add_comment", args: (id) => ({ pageId: id, body: "hi" }) },
        ];
        for (const p of probes) {
            const h = await call(client, p.name, p.args(F.dSecret.id));
            const m = missingId();
            const missing = await call(client, p.name, p.args(m));
            expect(h.isError, p.name).toBe(missing.isError);
            expect(scrub(h.text, [F.dSecret.id]), p.name).toBe(scrub(missing.text, [m]));
            expect(leaks(h.text), p.name).toEqual([]);
        }
    });

    it("read tools never return a canary, even when asked about hidden things", async () => {
        const client = await connect(F.reader.token);
        const out: string[] = [];
        out.push((await call(client, "whoami", {})).text);
        out.push((await call(client, "list_spaces", {})).text);
        out.push((await call(client, "get_page_tree", { spaceKey: F.sd.key })).text);
        out.push((await call(client, "get_page_tree", { spaceId: F.se.id })).text);
        out.push((await call(client, "get_page_tree", { spaceKey: F.se.key })).text);
        await flushSearchIndex();
        out.push((await call(client, "search", { query: "таємний" })).text);
        await flushSearchIndex();
        out.push((await call(client, "search", { query: "секрет таємний" })).text);
        await flushSearchIndex();
        out.push((await call(client, "search", { query: "таємни" })).text);
        out.push((await call(client, "list_stale_pages", {})).text);
        out.push((await call(client, "list_proposals", {})).text);
        out.push((await call(client, "list_stale_pages", { spaceId: F.se.id })).text);
        out.push((await call(client, "read_page", { pageId: F.dSecretOpen.id })).text);
        out.push((await call(client, "validate_content", { contentMd: `[x](/pages/${F.dSecret.id}) [y](/pages/${missingId()})` })).text);
        const blob = out.join("\n");
        expect(leaks(blob)).toEqual([]);
    });

    it("validate_content says the same about a hidden link as about a missing one", async () => {
        const client = await connect(F.reader.token);
        const hidden = await call(client, "validate_content", { contentMd: `Див. [сторінку](/pages/${F.dSecret.id}).` });
        const m = missingId();
        const missing = await call(client, "validate_content", { contentMd: `Див. [сторінку](/pages/${m}).` });
        expect(scrub(hidden.text, [F.dSecret.id])).toBe(scrub(missing.text, [m]));
        expect(leaks(hidden.text)).toEqual([]);
    });

    it("the reader's MCP tool list is fixed by the grants and the token, not by what is hidden", async () => {
        const client = await connect(F.reader.token);
        const names = (await client.listTools()).tools.map((t) => t.name);
        expect(names).toContain("read_page");
        expect(names).toContain("validate_content");
        expect(leaks(names.join(" "))).toEqual([]);
    });
});

// ---- AI retrieval ------------------------------------------------------------------

describe("AI retrieval", () => {
    it("ask sources and the prompt built from them never include a hidden page", async () => {
        const actor = await readerActor();
        const ctx = await retrieveForAsk(svc, actor, `${F.tagA} секрет таємний вміст загальний термін`);
        expect(ctx.sources.map((s) => s.pageId)).not.toEqual(expect.arrayContaining([F.dSecret.id]));
        expect(ctx.sources.some((s) => F.canaries.includes(s.pageId))).toBe(false);
        const prompt = askMessages("питання", [], ctx);
        expect(leaks(JSON.stringify(prompt))).toEqual([]);
        expect(leaks(JSON.stringify(ctx))).toEqual([]);
    });
});

// ---- admin-only surfaces ---------------------------------------------------------

describe("admin-only surfaces refuse the agent without leaking", () => {
    it("audit, webhooks and digest preview are not available to an agent", async () => {
        for (const url of ["/api/admin/audit", "/api/admin/webhooks", "/api/admin/digest/preview"]) {
            const res = await rest("GET", url, F.reader.token);
            expect([401, 403, 404], url).toContain(res.status);
            expect(leaks(res.body), url).toEqual([]);
        }
    });
});

// ---- tokens and revocation -----------------------------------------------------

describe("token caps and revocation", () => {
    it("a token capped to space A cannot see space B although the agent has a grant there", async () => {
        const ag = await svc.createAgent(admin, { name: `capped-${F.tagA}` });
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.sb.id, principalType: "agent", principalId: ag.id, level: "edit" });
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.sa.id, principalType: "agent", principalId: ag.id, level: "edit" });
        const { token } = await svc.createToken(admin, ag.id, { name: "a-only", maxLevel: "edit", spaceIds: [F.sa.id], pageIds: null, tools: null });
        const list = JSON.parse((await rest("GET", "/api/spaces", token)).body) as SpaceDto[];
        expect(list.map((s) => s.id)).toEqual([F.sa.id]);
        const b = await rest("GET", `/api/pages/${F.b1.id}`, token);
        const bMissing = await rest("GET", `/api/pages/${missingId()}`, token);
        expect(b.status).toBe(404);
        expect(b.status).toBe(bMissing.status);
        const spaceB = await rest("GET", `/api/spaces/${F.sb.id}`, token);
        expect(spaceB.status).toBe(404);
        expect(leaks(spaceB.body)).toEqual([]);
    });

    it("a page-scoped token sees its subtree only and not the space root", async () => {
        const ag = await svc.createAgent(admin, { name: `pagescoped-${F.tagA}` });
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.sd.id, principalType: "agent", principalId: ag.id, level: "edit" });
        const { token } = await svc.createToken(admin, ag.id, { name: "p", maxLevel: "edit", spaceIds: null, pageIds: [F.dSecretOpen.id], tools: null });
        const tree = await rest("GET", `/api/spaces/${F.sd.id}/tree`, token);
        const ids = (JSON.parse(tree.body) as { id: string }[]).map((n) => n.id);
        expect(ids).toEqual([F.dSecretOpen.id]);
        expect(leaks(tree.body)).toEqual([]);
        const dOpen = await rest("GET", `/api/pages/${F.dOpen.id}`, token);
        expect(dOpen.status).toBe(404);
        // The space shows up only because it has a readable page, and its root level is none for a page-scoped token.
        const root = await rest("GET", `/api/spaces/${F.sd.id}`, token);
        expect(root.status).toBe(200);
        expect((JSON.parse(root.body) as SpaceDto).level).toBe("none");
    });

    it("a read token cannot edit, comment through MCP, or see edit tools", async () => {
        const ag = await svc.createAgent(admin, { name: `readonly-${F.tagA}` });
        await svc.setGrant(admin, { resourceType: "space", resourceId: F.sa.id, principalType: "agent", principalId: ag.id, level: "edit" });
        const { token } = await svc.createToken(admin, ag.id, { name: "r", maxLevel: "read", spaceIds: null, pageIds: null, tools: null });
        const patch = await rest("PATCH", `/api/pages/${F.a1.id}`, token, { baseVersion: F.a1.version, contentMd: "x", message: "m" });
        expect(patch.status).toBeGreaterThanOrEqual(400);
        expect(patch.status).not.toBe(200);
        const client = await connect(token);
        const names = (await client.listTools()).tools.map((t) => t.name);
        expect(names).not.toContain("update_page");
        expect(names).not.toContain("replace_section");
        const edited = await call(client, "replace_section", { pageId: F.a1.id, baseVersion: F.a1.version, section: "x", content: "y", message: "m" }).catch(() => ({ isError: true, text: "" }));
        expect(edited.isError).toBe(true);
    });

    it("revoking a grant takes effect on the very next request, for pages and for spaces", async () => {
        const ag = await svc.createAgent(admin, { name: `revoke-${F.tagA}` });
        const { token } = await svc.createToken(admin, ag.id, { name: "r", maxLevel: "edit", spaceIds: null, pageIds: null, tools: null });
        const g = await svc.setGrant(admin, { resourceType: "page", resourceId: F.a1.id, principalType: "agent", principalId: ag.id, level: "read" });
        expect((await rest("GET", `/api/pages/${F.a1.id}`, token)).status).toBe(200);
        await svc.removeGrant(admin, g.id);
        expect((await rest("GET", `/api/pages/${F.a1.id}`, token)).status).toBe(404);

        const gs = await svc.setGrant(admin, { resourceType: "space", resourceId: F.sa.id, principalType: "agent", principalId: ag.id, level: "read" });
        expect((await rest("GET", `/api/pages/${F.a1.id}`, token)).status).toBe(200);
        await svc.removeGrant(admin, gs.id);
        expect((await rest("GET", `/api/pages/${F.a1.id}`, token)).status).toBe(404);
        expect(JSON.parse((await rest("GET", "/api/spaces", token)).body)).toEqual([]);
    });

    it("a hidden page turned visible by a new grant shows up on the next request", async () => {
        const ag = await svc.createAgent(admin, { name: `grant-${F.tagA}` });
        const { token } = await svc.createToken(admin, ag.id, { name: "r", maxLevel: "read", spaceIds: null, pageIds: null, tools: null });
        expect((await rest("GET", `/api/pages/${F.e1.id}`, token)).status).toBe(404);
        await svc.setGrant(admin, { resourceType: "page", resourceId: F.e1.id, principalType: "agent", principalId: ag.id, level: "read" });
        const res = await rest("GET", `/api/pages/${F.e1.id}`, token);
        expect(res.status).toBe(200);
    });
});

// ---- counts in MCP whoami ------------------------------------------------------------

describe("whoami", () => {
    it("lists only visible spaces with the reader's pageCount", async () => {
        const client = await connect(F.reader.token);
        const out = (await call(client, "whoami", {})).text;
        expect(out).not.toContain(F.se.key);
        expect(out).not.toContain(F.se.id);
        expect(out).toContain(`${F.sa.key}`);
        expect(leaks(out)).toEqual([]);
    });
});

describe("directory", () => {
    it("the principal directory carries no page, space or agent that the reader cannot see", async () => {
        // The directory is for logged-in humans; an agent is refused outright, and the refusal must not leak anything.
        const res = await rest("GET", "/api/directory", F.reader.token);
        expect(res.status).toBe(403);
        expect(leaks(res.body)).toEqual([]);
    });
});

// Sanity: the canaries exist for the admin, so the scans above are not vacuous.
describe("sanity: the fixture is real", () => {
    it("the admin sees the hidden page bodies and the search finds them", async () => {
        await flushSearchIndex();
        const res = await svc.searchDetailed(admin, F.tagA, { limit: 50 });
        expect(res.total).toBeGreaterThanOrEqual(5);
        const page = await svc.getPage(admin, F.dSecret.id);
        expect(page.title).toBe(F.dSecret.title);
    });
});

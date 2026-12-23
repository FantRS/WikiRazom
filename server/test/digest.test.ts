import { createServer, type Server } from "node:http";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFromToken, hashPassword } from "../src/auth.js";
import { buildDigest, Digest, digestFromEnv, DigestScheduler, isoDay, isoWeekKey, splitForTelegram } from "../src/digest.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createServices } from "../src/services.js";
import type { Services } from "../src/contract.js";
import type { Actor } from "../src/types.js";
import { buildMessage, encodeHeader, sendMail } from "../src/smtp.js";
import { getSetting } from "../src/settings.js";

interface Fake {
    base: string;
    close(): Promise<void>;
}

interface TelegramFake extends Fake {
    requests: { path: string; body: Record<string, unknown> }[];
}

interface SmtpFake {
    port: number;
    messages: string[];
    commands: string[];
    close(): Promise<void>;
}

let db: Db;
let svc: Services;
let app: FastifyInstance;
let admin: Actor;
let adminCookie: string;
let spaceId: string;
let spaceName: string;
let spaceKey: string;
let stalePageTitle: string;
let soonPageTitle: string;
let agentName: string;
let agentToken: string;
let seq = 0;

const ADMIN_EMAIL = "admin@digest.test";
const ADMIN_PASSWORD = "admin-pass-123";
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;
const DAY = 86_400_000;

async function listen(server: Server | NetServer): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    return (server.address() as AddressInfo).port;
}

const close = (server: Server | NetServer): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

function startTelegram(fail?: string): Promise<TelegramFake> {
    const requests: TelegramFake["requests"] = [];
    const server = createServer((req, res) => {
        let raw = "";
        req.setEncoding("utf8");
        req.on("data", (c: string) => (raw += c));
        req.on("end", () => {
            requests.push({ path: req.url ?? "", body: JSON.parse(raw || "{}") });
            if (fail) {
                res.writeHead(401, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: false, description: fail }));
                return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, result: {} }));
        });
    });
    return listen(server).then((port) => ({ base: `http://127.0.0.1:${port}`, requests, close: () => close(server) }));
}

function startWebhook(status = 200): Promise<Fake & { hits: string[] }> {
    const hits: string[] = [];
    const server = createServer((req, res) => {
        let raw = "";
        req.setEncoding("utf8");
        req.on("data", (c: string) => (raw += c));
        req.on("end", () => {
            hits.push(raw);
            res.writeHead(status);
            res.end("ok");
        });
    });
    return listen(server).then((port) => ({ base: `http://127.0.0.1:${port}`, hits, close: () => close(server) }));
}

/** A small SMTP server: EHLO, AUTH LOGIN, MAIL, RCPT, DATA, QUIT. Records the commands and the message bodies. */
function startSmtp(authOk = true): Promise<SmtpFake> {
    const messages: string[] = [];
    const commands: string[] = [];
    const server = createNetServer((sock) => {
        sock.setEncoding("utf8");
        sock.on("error", () => undefined);
        sock.write("220 fake.test ESMTP\r\n");
        let buf = "";
        let inData = false;
        let data = "";
        let authStep = 0;
        sock.on("data", (chunk: string) => {
            buf += chunk;
            let idx = buf.indexOf("\r\n");
            while (idx !== -1) {
                const line = buf.slice(0, idx);
                buf = buf.slice(idx + 2);
                idx = buf.indexOf("\r\n");
                if (inData) {
                    if (line === ".") {
                        inData = false;
                        messages.push(data);
                        data = "";
                        sock.write("250 queued\r\n");
                    } else {
                        data += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
                    }
                    continue;
                }
                commands.push(line);
                const up = line.toUpperCase();
                if (authStep === 1) {
                    authStep = 2;
                    sock.write("334 UGFzc3dvcmQ6\r\n");
                } else if (authStep === 2) {
                    authStep = 0;
                    sock.write(authOk ? "235 2.7.0 accepted\r\n" : "535 5.7.8 bad credentials\r\n");
                } else if (up.startsWith("EHLO")) {
                    sock.write("250-fake.test\r\n250 AUTH LOGIN\r\n");
                } else if (up === "AUTH LOGIN") {
                    authStep = 1;
                    sock.write("334 VXNlcm5hbWU6\r\n");
                } else if (up.startsWith("MAIL FROM") || up.startsWith("RCPT TO")) {
                    sock.write("250 ok\r\n");
                } else if (up === "DATA") {
                    inData = true;
                    sock.write("354 end with <CRLF>.<CRLF>\r\n");
                } else if (up === "QUIT") {
                    sock.write("221 bye\r\n");
                    sock.end();
                } else {
                    sock.write("502 unknown\r\n");
                }
            }
        });
    });
    return listen(server).then((port) => ({ port, messages, commands, close: () => close(server) }));
}

/** Splits a raw message into its headers and the (base64) body. */
function parseMail(raw: string): { headers: Record<string, string>; text: string } {
    const sep = raw.indexOf("\r\n\r\n");
    const head = raw.slice(0, sep);
    const headers: Record<string, string> = {};
    for (const line of head.split("\r\n")) {
        const i = line.indexOf(":");
        if (i > 0) headers[line.slice(0, i)] = line.slice(i + 1).trim();
    }
    const body = raw.slice(sep + 4).replace(/\r\n/g, "");
    return { headers, text: Buffer.from(body, "base64").toString("utf8") };
}

function decodeSubject(value: string): string {
    const m = /^=\?UTF-8\?B\?(.+)\?=$/.exec(value);
    return m ? Buffer.from(m[1], "base64").toString("utf8") : value;
}

beforeAll(async () => {
    db = await openDb({ pgliteDir: "memory" });
    svc = createServices(db);
    const id = newId();
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [id, ADMIN_EMAIL, "Адмін", await hashPassword(ADMIN_PASSWORD)],
    );
    admin = { type: "user", id, name: "Адмін", email: ADMIN_EMAIL, isAdmin: true };

    const owner = await svc.createUser(admin, { email: `${uid("o")}@digest.test`, name: "Олена", password: "password-123" });
    spaceKey = uid("DG");
    spaceName = `Продукт ${uid("N")}`;
    const sp = await svc.createSpace(admin, { key: spaceKey, name: spaceName });
    spaceId = sp.id;

    // Stale: interval 1 day, last verified 10 days ago, owner set.
    stalePageTitle = uid("Онбординг");
    const stale = await svc.createPage(admin, { spaceId, title: stalePageTitle, contentMd: "текст", reviewIntervalDays: 1 });
    // Due in 5 days: interval 10 days, verified 5 days ago.
    soonPageTitle = uid("Тарифи");
    const soon = await svc.createPage(admin, { spaceId, title: soonPageTitle, contentMd: "тарифи", reviewIntervalDays: 10 });
    // Not listed: interval 30 days, verified now.
    await svc.createPage(admin, { spaceId, title: uid("Далеко"), reviewIntervalDays: 30 });
    await db.query("UPDATE pages SET verified_at = now() - interval '10 days' WHERE id = $1", [stale.id]);
    await db.query("UPDATE pages SET verified_at = now() - interval '5 days' WHERE id = $1", [soon.id]);
    await db.query("UPDATE pages SET owner_id = $2 WHERE id = $1", [stale.id, owner.id]);

    // Open proposals: an agent first (oldest), then a human.
    const ag = await svc.createAgent(admin, { name: uid("Claude") });
    agentName = ag.name;
    const tok = await svc.createToken(admin, ag.id, { name: "main", maxLevel: "propose", spaceIds: null, pageIds: null });
    agentToken = tok.token;
    await svc.setGrant(admin, { resourceType: "space", resourceId: spaceId, principalType: "agent", principalId: ag.id, level: "propose" });
    const agentActor = await agentFromToken(db, agentToken);
    if (!agentActor) throw new Error("agent token did not resolve");
    await svc.createProposal(agentActor, { kind: "edit", pageId: soon.id, baseVersion: soon.version, title: soon.title, contentMd: "нові тарифи", rationale: "оновлено" });
    await svc.createProposal(admin, { kind: "create", spaceId, title: "Нова сторінка", contentMd: "нова" });

    await svc.addComment(admin, stale.id, "питання");

    app = await buildApp({ db, digest: new Digest(db) });
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
    const raw = res.headers["set-cookie"];
    const match = /wrz_session=([^;]+)/.exec(Array.isArray(raw) ? raw[0] : (raw ?? ""));
    if (!match) throw new Error("login failed");
    adminCookie = `wrz_session=${match[1]}`;
}, 60_000);

afterAll(async () => {
    await app?.close();
    await db?.close();
});

// ---- configuration -----------------------------------------------------------------

describe("digestFromEnv", () => {
    it("has no channels and defaults to Monday 09:00", () => {
        const { config, schedule } = digestFromEnv({});
        expect(config.telegram).toBeUndefined();
        expect(config.email).toBeUndefined();
        expect(config.webhookUrl).toBeUndefined();
        expect(schedule).toEqual({ day: 1, hour: 9 });
    });

    it("reads Telegram, SMTP and webhook channels", () => {
        const { config, schedule } = digestFromEnv({
            TELEGRAM_BOT_TOKEN: "1:T",
            TELEGRAM_CHAT_ID: "-100",
            SMTP_HOST: "smtp.test",
            SMTP_PORT: "465",
            SMTP_USER: "u@test",
            SMTP_PASS: "p",
            DIGEST_TO: "a@test, b@test",
            DIGEST_WEBHOOK_URL: "https://hooks.test/x",
            DIGEST_DAY: "5",
            DIGEST_HOUR: "18",
        });
        expect(config.telegram).toEqual({ token: "1:T", chatId: "-100" });
        expect(config.email?.to).toEqual(["a@test", "b@test"]);
        expect(config.email?.smtp).toMatchObject({ host: "smtp.test", port: 465, secure: "tls", from: "u@test" });
        expect(config.webhookUrl).toBe("https://hooks.test/x");
        expect(schedule).toEqual({ day: 5, hour: 18 });
    });

    it("splits a comma-joined DIGEST_TO into distinct recipients and refuses a malformed one at startup", () => {
        const { config } = digestFromEnv({ SMTP_HOST: "h", DIGEST_TO: "a@t.example, b@t.example,a@t.example", SMTP_FROM: "w@t" });
        expect(config.email?.to).toEqual(["a@t.example", "b@t.example"]);
        expect(() => digestFromEnv({ SMTP_HOST: "h", DIGEST_TO: "a@t, not an address", SMTP_FROM: "w@t" })).toThrow(/DIGEST_TO/);
    });

    it("picks STARTTLS for other ports unless SMTP_SECURE says otherwise", () => {
        const base = { SMTP_HOST: "h", DIGEST_TO: "a@t", SMTP_FROM: "w@t" };
        expect(digestFromEnv({ ...base, SMTP_PORT: "587" }).config.email?.smtp.secure).toBe("starttls");
        expect(digestFromEnv({ ...base, SMTP_PORT: "465", SMTP_SECURE: "starttls" }).config.email?.smtp.secure).toBe("starttls");
    });

    it("refuses half-filled or invalid settings instead of skipping them", () => {
        expect(() => digestFromEnv({ TELEGRAM_BOT_TOKEN: "1:T" })).toThrow(/TELEGRAM_CHAT_ID/);
        expect(() => digestFromEnv({ DIGEST_TO: "a@t" })).toThrow(/SMTP_HOST/);
        expect(() => digestFromEnv({ DIGEST_TO: "a@t", SMTP_HOST: "h" })).toThrow(/SMTP_FROM/);
        expect(() => digestFromEnv({ DIGEST_DAY: "8" })).toThrow(/DIGEST_DAY/);
        expect(() => digestFromEnv({ DIGEST_HOUR: "24" })).toThrow(/DIGEST_HOUR/);
        expect(() => digestFromEnv({ SMTP_HOST: "h", DIGEST_TO: "a@t", SMTP_FROM: "w@t", SMTP_SECURE: "ssl" })).toThrow(/SMTP_SECURE/);
        expect(() => digestFromEnv({ DIGEST_WEBHOOK_URL: "ftp://x" })).toThrow(/DIGEST_WEBHOOK_URL/);
    });
});

describe("week and weekday", () => {
    it("computes ISO week keys and weekdays", () => {
        expect(isoWeekKey(new Date(2026, 9, 13))).toBe("2026-W42");
        expect(isoWeekKey(new Date(2024, 11, 30))).toBe("2025-W01");
        expect(isoWeekKey(new Date(2026, 0, 1))).toBe("2026-W01");
        expect(isoDay(new Date(2026, 9, 12))).toBe(1);
        expect(isoDay(new Date(2026, 9, 18))).toBe(7);
    });
});

// ---- content -----------------------------------------------------------------------

describe("digest content", () => {
    it("lists stale and soon-due pages by space with owners, and open proposals oldest first with agent marks", async () => {
        const content = await buildDigest(db, new Date());
        const text = content.text;
        expect(content.title).toMatch(/^WikiRazom: тижневий дайджест \(\d{2}\.\d{2}\.\d{4}\)$/);
        expect(text).toContain(`Простір «${spaceName}» (${spaceKey})`);
        expect(text).toContain(`${stalePageTitle}: прострочено на`);
        // createPage makes the creating user the owner, so the soon-due page belongs to the admin.
        expect(text).toMatch(new RegExp(`${soonPageTitle}: до \\d{2}\\.\\d{2}\\.\\d{4}, власник: Адмін`));
        expect(text).toContain("власник: Олена");
        expect(content.counts).toMatchObject({ stale: 1, dueSoon: 1, openProposals: 2, comments: 1 });

        const agentLine = text.indexOf(`🤖 ${agentName}:`);
        const humanLine = text.indexOf("Адмін: нова сторінка «Нова сторінка»");
        expect(agentLine).toBeGreaterThan(-1);
        expect(humanLine).toBeGreaterThan(agentLine);
        expect(text).toContain("Відкриті пропозиції: 2 (найстаріші першими)");
        expect(text).toContain("Зміни за тиждень:");
        expect(text).toContain("Нові коментарі: 1");
    });

    it("serves the preview to admins only, through REST and the service", async () => {
        const res = await app.inject({ method: "GET", url: "/api/admin/digest/preview", headers: { cookie: adminCookie } });
        expect(res.statusCode).toBe(200);
        expect(res.json().text).toContain(stalePageTitle);
        expect(res.json().channels).toEqual([]);

        const digest = new Digest(db);
        const human: Actor = { type: "user", id: newId(), name: "Людина", email: "x@digest.test", isAdmin: false };
        const agent: Actor = { type: "agent", id: newId(), name: "Агент", token: null };
        await expect(digest.preview(human)).rejects.toMatchObject({ status: 403 });
        await expect(digest.preview(agent)).rejects.toMatchObject({ status: 403 });
        const anon = await app.inject({ method: "GET", url: "/api/admin/digest/preview" });
        expect(anon.statusCode).toBe(401);
    });

    it("refuses a send when no channel is configured", async () => {
        await expect(new Digest(db).send(admin)).rejects.toMatchObject({ status: 400 });
        const res = await app.inject({ method: "POST", url: "/api/admin/digest/send", headers: { cookie: adminCookie } });
        expect(res.statusCode).toBe(400);
    });
});

// ---- channels ----------------------------------------------------------------------

describe("splitForTelegram", () => {
    it("returns short text as is and splits long text at line breaks without losing any", () => {
        expect(splitForTelegram("короткий")).toEqual(["короткий"]);
        const lines = Array.from({ length: 300 }, (_, i) => `рядок ${i} ${"ї".repeat(20)}`);
        const text = lines.join("\n");
        expect(text.length).toBeGreaterThan(4000);
        const parts = splitForTelegram(text);
        expect(parts.length).toBeGreaterThan(1);
        for (const p of parts) expect(p.length).toBeLessThanOrEqual(4000);
        expect(parts.join("\n")).toBe(text);
    });

    it("cuts a very long line without splitting a surrogate pair", () => {
        const text = `${"a".repeat(3999)}🤖${"b".repeat(500)}`;
        const parts = splitForTelegram(text);
        for (const p of parts) {
            expect(p.length).toBeLessThanOrEqual(4000);
            // No lone surrogate: every high surrogate is followed by a low one, and no low one is left alone.
            expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(p)).toBe(false);
        }
        expect(parts.join("")).toBe(text);
    });
});

describe("SMTP client", () => {
    it("builds a UTF-8 message with an encoded subject and base64 body", () => {
        const raw = buildMessage("Wiki <w@test.local>", ["a@test.local"], { subject: "Дайджест", text: "Привіт" });
        expect(raw).toContain("Content-Transfer-Encoding: base64");
        expect(decodeSubject(encodeHeader("Дайджест"))).toBe("Дайджест");
        expect(parseMail(raw).text).toBe("Привіт");
    });

    it("refuses header injection before connecting", async () => {
        await expect(sendMail({ host: "127.0.0.1", port: 1, secure: "none", from: "w@test.local" }, { to: ["a@test\r\nBcc: x@y"], subject: "s", text: "t" })).rejects.toThrow(/переноси/);
        await expect(sendMail({ host: "127.0.0.1", port: 1, secure: "none", from: "w@test.local" }, { to: [], subject: "s", text: "t" })).rejects.toThrow(/отримувачів/);
    });

    it("sends each recipient as its own RCPT TO and refuses a comma-joined address before connecting", async () => {
        const smtp = await startSmtp();
        try {
            await sendMail({ host: "127.0.0.1", port: smtp.port, secure: "none", from: "w@test.local" }, { to: ["a@test.local", "b@test.local"], subject: "s", text: "t" });
            expect(smtp.commands.filter((c) => c.startsWith("RCPT TO:"))).toEqual(["RCPT TO:<a@test.local>", "RCPT TO:<b@test.local>"]);
        } finally {
            await smtp.close();
        }
        await expect(sendMail({ host: "127.0.0.1", port: 1, secure: "none", from: "w@test.local" }, { to: ["a@test.local, b@test.local"], subject: "s", text: "t" })).rejects.toThrow(/некоректна/);
    });

    it("authenticates, sends and quits against a fake server", async () => {
        const smtp = await startSmtp();
        try {
            await sendMail(
                { host: "127.0.0.1", port: smtp.port, secure: "none", user: "wiki@test.local", pass: "pw", from: "WikiRazom <wiki@test.local>" },
                { to: ["team@test.local"], subject: "Тест ✓", text: "рядок\n.крапка на початку" },
            );
            expect(smtp.commands.some((c) => c === "AUTH LOGIN")).toBe(true);
            expect(smtp.commands).toContain(Buffer.from("wiki@test.local").toString("base64"));
            expect(smtp.commands).toContain("MAIL FROM:<wiki@test.local>");
            expect(smtp.commands).toContain("RCPT TO:<team@test.local>");
            expect(smtp.messages).toHaveLength(1);
            const mail = parseMail(smtp.messages[0]);
            expect(decodeSubject(mail.headers.Subject)).toBe("Тест ✓");
            expect(mail.text).toBe("рядок\n.крапка на початку");
        } finally {
            await smtp.close();
        }
    });

    it("reports a rejected login as an error", async () => {
        const smtp = await startSmtp(false);
        try {
            await expect(
                sendMail({ host: "127.0.0.1", port: smtp.port, secure: "none", user: "u@t", pass: "bad", from: "w@t" }, { to: ["a@t"], subject: "s", text: "t" }),
            ).rejects.toThrow(/SMTP 535/);
        } finally {
            await smtp.close();
        }
    });
});

describe("sending", () => {
    let telegram: TelegramFake;
    let smtp: SmtpFake;
    let hook: Fake & { hits: string[] };

    beforeAll(async () => {
        telegram = await startTelegram();
        smtp = await startSmtp();
        hook = await startWebhook();
    });

    afterAll(async () => {
        await telegram?.close();
        await smtp?.close();
        await hook?.close();
    });

    const fullConfig = () => ({
        telegram: { token: "123:TEST", chatId: "42", apiBase: telegram.base },
        email: {
            smtp: { host: "127.0.0.1", port: smtp.port, secure: "none" as const, user: "wiki@test.local", pass: "pw", from: "WikiRazom <wiki@test.local>" },
            to: ["team@test.local"],
        },
        webhookUrl: `${hook.base}/digest`,
        allowPrivateWebhook: true,
    });

    it("sends to every channel and records the week", async () => {
        const digest = new Digest(db, fullConfig());
        const result = await digest.send(admin);
        expect(result.results.map((r) => [r.channel, r.ok])).toEqual([
            ["telegram", true],
            ["email", true],
            ["webhook", true],
        ]);
        expect(result.week).toBe(isoWeekKey(new Date()));

        const [tg] = telegram.requests;
        expect(tg.path).toBe("/bot123:TEST/sendMessage");
        expect(tg.body).toMatchObject({ chat_id: "42", disable_web_page_preview: true });
        expect(String(tg.body.text)).toContain(stalePageTitle);

        expect(smtp.messages).toHaveLength(1);
        const mail = parseMail(smtp.messages[0]);
        expect(decodeSubject(mail.headers.Subject)).toContain("тижневий дайджест");
        expect(mail.text).toContain(`Простір «${spaceName}»`);
        expect(smtp.commands).toContain("RCPT TO:<team@test.local>");

        expect(JSON.parse(hook.hits[0]).text).toContain(stalePageTitle);

        const state = await getSetting<{ week: string }>(db, "digest.state");
        expect(state?.week).toBe(result.week);
    });

    it("reports each channel's failure separately and hides the bot token", async () => {
        const failing = await startTelegram("Unauthorized: token 123:TEST was rejected");
        const badHook = await startWebhook(500);
        try {
            const digest = new Digest(db, {
                telegram: { token: "123:TEST", chatId: "42", apiBase: failing.base },
                email: fullConfig().email,
                webhookUrl: `${badHook.base}/digest`,
                allowPrivateWebhook: true,
            });
            const result = await digest.send(admin);
            const byChannel = Object.fromEntries(result.results.map((r) => [r.channel, r]));
            expect(byChannel.telegram.ok).toBe(false);
            expect(byChannel.telegram.error).toContain("***");
            expect(byChannel.telegram.error).not.toContain("123:TEST");
            expect(byChannel.email.ok).toBe(true);
            expect(byChannel.webhook).toMatchObject({ ok: false, error: "HTTP 500" });
        } finally {
            await failing.close();
            await badHook.close();
        }
    });

    it("reports a rejected SMTP login as that channel's error", async () => {
        const failingSmtp = await startSmtp(false);
        try {
            const digest = new Digest(db, { email: { smtp: { host: "127.0.0.1", port: failingSmtp.port, secure: "none", user: "u@t", pass: "x", from: "w@t" }, to: ["a@t"] } });
            const result = await digest.send(admin);
            expect(result.results[0]).toMatchObject({ channel: "email", ok: false });
            expect(result.results[0].error).toMatch(/SMTP 535/);
        } finally {
            await failingSmtp.close();
        }
    });

});

// ---- schedule ----------------------------------------------------------------------

describe("scheduler", () => {
    it("повторює тільки невдалі канали через 5 та 30 хв, навіть після перезапуску", async () => {
        const telegram = await startTelegram();
        const hook = await startWebhook(503);
        try {
            const digest = new Digest(db, {
                telegram: { token: "5:S", chatId: "7", apiBase: telegram.base },
                webhookUrl: hook.base, allowPrivateWebhook: true,
            });
            const schedule = { day: 1, hour: 9 };
            const scheduler = new DigestScheduler(db, digest, schedule);
            const at = (minute: number) => new Date(2031, 0, 6, 9, minute);
            expect(await Promise.all([scheduler.tick(at(0)), scheduler.tick(at(0))])).toEqual([true, false]);
            expect(await scheduler.tick(at(4))).toBe(false);
            expect(await scheduler.tick(at(5))).toBe(true);
            const fresh = new DigestScheduler(db, digest, schedule);
            expect(await fresh.tick(at(34))).toBe(false);
            expect(await fresh.tick(at(35))).toBe(true);
            expect(await fresh.tick(at(95))).toBe(false);
            expect(telegram.requests).toHaveLength(1);
            expect(hook.hits).toHaveLength(3);
        } finally {
            await telegram.close();
            await hook.close();
            await db.query("DELETE FROM settings WHERE key = 'digest.state'");
        }
    });

    it("sends once per ISO week, on the configured day and hour, and catches up later the same day", async () => {
        const telegram = await startTelegram();
        try {
            const digest = new Digest(db, { telegram: { token: "5:S", chatId: "7", apiBase: telegram.base } });
            const scheduler = new DigestScheduler(db, digest, { day: 1, hour: 9 });
            const monday = new Date(2031, 0, 1);
            while (monday.getDay() !== 1) monday.setDate(monday.getDate() + 1);
            const at = (d: Date, h: number, m = 0): Date => {
                const x = new Date(d);
                x.setHours(h, m, 0, 0);
                return x;
            };
            const nextMonday = new Date(monday.getTime() + 7 * DAY);

            expect(await scheduler.tick(at(monday, 8, 59))).toBe(false);
            expect(await scheduler.tick(at(monday, 9, 0))).toBe(true);
            expect(await scheduler.tick(at(monday, 15, 0))).toBe(false);
            expect(await scheduler.tick(at(new Date(monday.getTime() + DAY), 10, 0))).toBe(false);
            expect(telegram.requests).toHaveLength(1);

            expect(await scheduler.tick(at(nextMonday, 9, 5))).toBe(true);
            expect(await scheduler.tick(at(nextMonday, 12, 0))).toBe(false);
            expect(telegram.requests).toHaveLength(2);

            // A server that was down at 09:00 sends later the same day, once.
            const later = new Date(nextMonday.getTime() + 14 * DAY);
            const fresh = new DigestScheduler(db, digest, { day: 1, hour: 9 });
            expect(await fresh.tick(at(later, 17, 0))).toBe(true);
            expect(await fresh.tick(at(later, 18, 0))).toBe(false);
            expect(telegram.requests).toHaveLength(3);
        } finally {
            await telegram.close();
        }
    });

    it("does nothing without configured channels", async () => {
        const scheduler = new DigestScheduler(db, new Digest(db), { day: 1, hour: 0 });
        expect(await scheduler.tick(new Date(2031, 0, 6, 9, 0))).toBe(false);
    });
});

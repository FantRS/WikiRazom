/**
 * Minimal SMTP client for the digest: implicit TLS (port 465), STARTTLS (587) or plain (25, local tests only).
 * AUTH LOGIN only. Ported from studio/lib/smtp.js and rewritten around a reply queue, so no response is lost
 * between a write and the read that follows it.
 */
import { randomUUID } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

export type SmtpSecurity = "tls" | "starttls" | "none";

export interface SmtpConfig {
    host: string;
    port?: number;
    secure: SmtpSecurity;
    user?: string;
    pass?: string;
    /** Sender, e.g. "WikiRazom <wiki@example.com>" or a bare address. */
    from: string;
    /** Idle timeout for every socket operation. Default 30 s. */
    timeoutMs?: number;
}

export interface MailMessage {
    to: string[];
    subject: string;
    text: string;
    html?: string;
}

interface Reply {
    code: number;
    text: string;
}

const CRLF = "\r\n";

/** RFC 2047 encoded-word for non-ASCII header values. */
export function encodeHeader(value: string): string {
    return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&" + CRLF);

/** The address inside "Name <addr>", or the value itself. indexOf instead of a regex: linear on hostile input. */
const bareAddress = (value: string): string => {
    const open = value.indexOf("<");
    const close = open === -1 ? -1 : value.indexOf(">", open + 1);
    return (close > open + 1 ? value.slice(open + 1, close) : value).trim();
};

const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const ADDRESS = new RegExp(`^[A-Za-z0-9!#$%&'*+/=?^_\`{|}~-]+(?:\\.[A-Za-z0-9!#$%&'*+/=?^_\`{|}~-]+)*@${LABEL}(?:\\.${LABEL})*$`);

/** A single bare addr-spec ("name@domain"): no display name, no comma, no whitespace, no CR/LF. */
export const isPlainAddress = (value: string): boolean => value.length <= 254 && ADDRESS.test(value);

function assertLine(value: string, what: string): void {
    if (/[\r\n]/.test(value)) throw new Error(`SMTP: переноси рядків заборонені у полі «${what}»`);
}

export function buildMessage(from: string, to: string[], msg: Pick<MailMessage, "subject" | "text" | "html">): string {
    const boundary = `b${randomUUID().replace(/-/g, "")}`;
    const head = [
        `From: ${from}`,
        `To: ${to.join(", ")}`,
        `Subject: ${encodeHeader(msg.subject)}`,
        "MIME-Version: 1.0",
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${randomUUID()}@wikirazom>`,
    ];
    if (msg.html) {
        return head
            .concat([
                `Content-Type: multipart/alternative; boundary="${boundary}"`,
                "",
                `--${boundary}`,
                "Content-Type: text/plain; charset=UTF-8",
                "Content-Transfer-Encoding: base64",
                "",
                b64(msg.text),
                `--${boundary}`,
                "Content-Type: text/html; charset=UTF-8",
                "Content-Transfer-Encoding: base64",
                "",
                b64(msg.html),
                `--${boundary}--`,
                "",
            ])
            .join(CRLF);
    }
    return head.concat(["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(msg.text), ""]).join(CRLF);
}

class SmtpSession {
    private sock: Socket | TLSSocket;
    private buf = "";
    private pending: string[] = [];
    private readonly replies: Reply[] = [];
    private readonly waiters: { resolve: (r: Reply) => void; reject: (e: Error) => void }[] = [];
    private failure: Error | null = null;

    constructor(
        sock: Socket | TLSSocket,
        private readonly timeoutMs: number,
    ) {
        this.sock = sock;
        this.attach(sock);
    }

    private attach(sock: Socket | TLSSocket): void {
        sock.setEncoding("utf8");
        sock.setTimeout(this.timeoutMs, () => this.abort(new Error("SMTP: час очікування вичерпано")));
        sock.on("data", (chunk: string) => {
            this.buf += chunk;
            this.parse();
        });
        sock.on("error", (err) => this.fail(err));
        sock.on("close", () => this.fail(new Error("SMTP: з'єднання закрито")));
    }

    private parse(): void {
        let idx = this.buf.indexOf(CRLF);
        while (idx !== -1) {
            const line = this.buf.slice(0, idx);
            this.buf = this.buf.slice(idx + 2);
            this.pending.push(line);
            // The last line of a reply is "NNN text" (or a bare "NNN"); "NNN-text" continues it.
            if (/^\d{3}( |$)/.test(line)) {
                const reply: Reply = { code: Number(line.slice(0, 3)), text: this.pending.join("\n") };
                this.pending = [];
                const waiter = this.waiters.shift();
                if (waiter) waiter.resolve(reply);
                else this.replies.push(reply);
            }
            idx = this.buf.indexOf(CRLF);
        }
    }

    private fail(err: Error): void {
        if (this.failure) return;
        this.failure = err;
        for (const w of this.waiters.splice(0)) w.reject(err);
    }

    abort(err: Error): void {
        this.fail(err);
        this.sock.destroy();
    }

    next(): Promise<Reply> {
        const queued = this.replies.shift();
        if (queued) return Promise.resolve(queued);
        if (this.failure) return Promise.reject(this.failure);
        return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
    }

    async command(line: string, expected: number[]): Promise<Reply> {
        this.sock.write(`${line}${CRLF}`);
        return this.expect(expected);
    }

    async expect(expected: number[]): Promise<Reply> {
        const reply = await this.next();
        if (!expected.includes(reply.code)) throw new Error(`SMTP ${reply.code}: ${reply.text.slice(0, 200)}`);
        return reply;
    }

    write(data: string): void {
        this.sock.write(data);
    }

    /** Upgrades the plain socket after a 220 reply to STARTTLS. Reply queue is reset: the server sends nothing before the handshake. */
    async startTls(host: string): Promise<void> {
        const plain = this.sock;
        plain.removeAllListeners("data");
        plain.removeAllListeners("error");
        plain.removeAllListeners("close");
        plain.removeAllListeners("timeout");
        const secure = tlsConnect({ socket: plain, servername: host });
        this.buf = "";
        this.pending = [];
        this.replies.length = 0;
        this.sock = secure;
        this.attach(secure);
        await new Promise<void>((resolve, reject) => {
            secure.once("secureConnect", () => resolve());
            secure.once("error", reject);
        });
    }

    close(): void {
        this.sock.end();
        this.sock.destroy();
    }
}

async function openSession(cfg: SmtpConfig, timeoutMs: number): Promise<SmtpSession> {
    const tlsMode = cfg.secure === "tls";
    const raw: Socket | TLSSocket = tlsMode
        ? tlsConnect({ host: cfg.host, port: cfg.port ?? 465, servername: cfg.host })
        : netConnect({ host: cfg.host, port: cfg.port ?? (cfg.secure === "starttls" ? 587 : 25) });
    const session = new SmtpSession(raw, timeoutMs);
    await new Promise<void>((resolve, reject) => {
        raw.once(tlsMode ? "secureConnect" : "connect", () => resolve());
        raw.once("error", reject);
    });
    return session;
}

/**
 * Sends one message. Each recipient must be one plain address: a comma-joined string is refused rather than
 * split here, so every envelope RCPT TO is exactly one address the caller meant. Checked before any connection.
 */
export async function sendMail(cfg: SmtpConfig, msg: MailMessage): Promise<void> {
    const recipients = msg.to.map((r) => r.trim()).filter(Boolean);
    if (recipients.length === 0) throw new Error("SMTP: немає отримувачів");
    assertLine(cfg.from, "From");
    assertLine(msg.subject, "Subject");
    for (const r of recipients) {
        if (!isPlainAddress(r)) throw new Error("SMTP: некоректна адреса отримувача: переноси рядків, коми й пробіли заборонені, одна адреса на елемент");
    }
    const timeoutMs = cfg.timeoutMs ?? 30_000;
    const message = buildMessage(cfg.from, recipients, msg).replace(/(^|\r\n)\./g, "$1..") + `${CRLF}.${CRLF}`;
    const session = await openSession(cfg, timeoutMs);
    try {
        const greeting = await session.next();
        if (greeting.code !== 220) throw new Error("SMTP: сервер не привітався");
        await session.command("EHLO wikirazom", [250]);
        if (cfg.secure === "starttls") {
            await session.command("STARTTLS", [220]);
            await session.startTls(cfg.host);
            await session.command("EHLO wikirazom", [250]);
        }
        if (cfg.user) {
            await session.command("AUTH LOGIN", [334]);
            await session.command(Buffer.from(cfg.user).toString("base64"), [334]);
            await session.command(Buffer.from(cfg.pass ?? "").toString("base64"), [235]);
        }
        await session.command(`MAIL FROM:<${bareAddress(cfg.from)}>`, [250]);
        for (const rcpt of recipients) await session.command(`RCPT TO:<${rcpt}>`, [250, 251]);
        await session.command("DATA", [354]);
        session.write(message);
        await session.expect([250]);
        await session.command("QUIT", [221]).catch(() => undefined);
    } finally {
        session.close();
    }
}

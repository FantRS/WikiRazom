/**
 * Live checks behind POST /api/admin/settings/test/:kind. Each check uses the configured values and returns only
 * `{ ok, message }`. Secrets (keys, tokens, passwords) and upstream response bodies are never echoed or logged.
 */
import { isIP, connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { postBody } from "../outbound.js";
import { checkVoice } from "../voice.js";
import { GOOGLE_CLIENT_ID } from "./registry.js";
import type { SettingsStore } from "./store.js";

export const CHECK_KINDS = ["ai", "smtp", "telegram", "webhook", "voice", "google"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export interface CheckResult {
    ok: boolean;
    message: string;
}

const CHECK_TIMEOUT_MS = 10_000;
const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";

const fail = (message: string): CheckResult => ({ ok: false, message });
const isTimeout = (err: unknown): boolean => err instanceof Error && err.name === "TimeoutError";

/** Runs one live check. Unknown kinds are rejected by the caller. */
export async function runCheck(kind: CheckKind, store: SettingsStore): Promise<CheckResult> {
    switch (kind) {
        case "ai":
            return checkAi(store);
        case "smtp":
            return checkSmtp(store);
        case "telegram":
            return checkTelegram(store);
        case "webhook":
            return checkWebhook(store);
        case "voice":
            return checkVoice(store);
        case "google":
            return checkGoogle(store);
    }
}

/** Google Drive settings: the client ID has the OAuth web-client shape and an API key is set. No network call. */
function checkGoogle(store: SettingsStore): CheckResult {
    const clientId = store.get("google.clientId").trim();
    if (!clientId) return fail("Не вказано OAuth Client ID");
    if (!GOOGLE_CLIENT_ID.test(clientId)) return fail("Client ID має вигляд 123456789-abc….apps.googleusercontent.com");
    if (store.get("google.apiKey").trim() === "") return fail("Не вказано ключ API для браузера");
    return { ok: true, message: "Client ID і ключ API заповнені (з Google не з'єднувалися)" };
}

/** A tiny Messages call with the configured key and the answer model. Tests point AI_BASE_URL at a fake upstream. */
async function checkAi(store: SettingsStore): Promise<CheckResult> {
    const apiKey = store.get("ai.apiKey");
    if (!apiKey) return fail("Ключ API не задано");
    const model = store.get("ai.answerModel");
    const base = (store.env.AI_BASE_URL?.trim() || ANTHROPIC_BASE_URL).replace(/\/+$/, "");
    let res: Response;
    try {
        res = await fetch(`${base}/v1/messages`, {
            method: "POST",
            headers: { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
            body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: "user", content: "Ping" }] }),
            signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        });
    } catch (err) {
        return fail(isTimeout(err) ? "AI-сервіс не відповів вчасно" : "AI-сервіс недоступний");
    }
    // The body is read only to release the connection; its text is never shown.
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true, message: `Модель ${model} відповідає` };
    if (res.status === 401 || res.status === 403) return fail("AI-сервіс відхилив ключ");
    if (res.status === 404) return fail(`Модель ${model} недоступна для цього ключа`);
    if (res.status === 429) return fail("AI перевантажений, спробуйте пізніше");
    return fail(`AI-сервіс повернув помилку (HTTP ${res.status})`);
}

/** Connects and sends EHLO. No login, no mail: a check that the server is reachable and speaks SMTP. */
async function checkSmtp(store: SettingsStore): Promise<CheckResult> {
    const host = store.get("digest.smtpHost").trim();
    if (!host) return fail("Не вказано SMTP-сервер");
    const mode = store.get("digest.smtpTls");
    const secure = mode === "tls" || mode === "none" ? mode : "starttls";
    return smtpEhlo({ host, port: store.get("digest.smtpPort"), secure }, CHECK_TIMEOUT_MS);
}

export function smtpEhlo(
    target: { host: string; port: number; secure: "starttls" | "tls" | "none" },
    timeoutMs: number,
): Promise<CheckResult> {
    return new Promise<CheckResult>((resolve) => {
        let settled = false;
        let buffer = "";
        let stage: "greeting" | "ehlo" = "greeting";
        const socket: Socket =
            target.secure === "tls"
                ? tlsConnect({ host: target.host, port: target.port, servername: isIP(target.host) ? undefined : target.host })
                : netConnect({ host: target.host, port: target.port });
        const where = `${target.host}:${target.port}`;
        const finish = (result: CheckResult): void => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(timeoutMs, () => finish(fail(`SMTP-сервер не відповів вчасно (${where})`)));
        socket.on("error", (err) => {
            const code = (err as NodeJS.ErrnoException).code ?? "помилка";
            finish(fail(`Не вдалося з'єднатися з SMTP-сервером (${code})`));
        });
        socket.on("close", () => finish(fail("SMTP-сервер закрив з'єднання")));
        socket.on("data", (chunk: Buffer) => {
            buffer += chunk.toString("latin1");
            const reply = completeReply(buffer);
            if (!reply) return;
            buffer = "";
            if (stage === "greeting") {
                if (reply.code !== 220) return finish(fail(`SMTP-сервер не готовий (код ${reply.code})`));
                stage = "ehlo";
                socket.write("EHLO wikirazom\r\n");
                return;
            }
            if (reply.code === 250) finish({ ok: true, message: `SMTP-сервер відповів на EHLO (${where})` });
            else finish(fail(`SMTP-сервер відхилив EHLO (код ${reply.code})`));
        });
    });
}

/** The code of the first complete SMTP reply (a line "NNN " ends a multi-line reply), or null while incomplete. */
function completeReply(text: string): { code: number } | null {
    const lines = text.split("\r\n");
    for (const line of lines.slice(0, -1)) {
        if (/^\d{3} /.test(line)) return { code: Number(line.slice(0, 3)) };
    }
    return null;
}

/** Telegram getMe: the token is valid and the bot is reachable. The token travels in the URL and is never echoed. */
async function checkTelegram(store: SettingsStore): Promise<CheckResult> {
    const token = store.get("digest.telegramBotToken");
    if (!token) return fail("Не вказано токен бота");
    let res: Response;
    try {
        res = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    } catch (err) {
        return fail(isTimeout(err) ? "Telegram не відповів вчасно" : "Telegram недоступний");
    }
    const body: unknown = await res.json().catch(() => null);
    if (res.ok && isRecord(body) && body.ok === true && isRecord(body.result)) {
        const username = typeof body.result.username === "string" ? body.result.username : "";
        return { ok: true, message: username ? `Бот @${username} доступний` : "Бот доступний" };
    }
    if (res.status === 401 || res.status === 404) return fail("Telegram відхилив токен бота");
    return fail(`Telegram повернув помилку (HTTP ${res.status})`);
}

/** One POST ping through the outbound guard (private addresses refused unless WEBHOOK_ALLOW_PRIVATE=1). */
async function checkWebhook(store: SettingsStore): Promise<CheckResult> {
    const raw = store.get("digest.webhookUrl").trim();
    if (!raw) return fail("Не вказано адресу вебхука");
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return fail("Некоректна адреса вебхука");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return fail("Адреса вебхука має бути http(s)://");
    const result = await postBody(
        url.toString(),
        { "content-type": "application/json", "user-agent": "WikiRazom" },
        JSON.stringify({ event: "ping", ts: new Date().toISOString() }),
        { allowPrivate: store.env.WEBHOOK_ALLOW_PRIVATE === "1", timeoutMs: store.get("webhooks.timeoutSeconds") * 1000 },
    );
    if (result.ok) return { ok: true, message: `Вебхук відповів (HTTP ${result.status})` };
    return fail(result.error ?? "Вебхук не відповів");
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

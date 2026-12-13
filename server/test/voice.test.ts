/**
 * Voice dictation: the transcription endpoint against a fake OpenAI-compatible speech service, the AI polish against a fake
 * Anthropic upstream, the status endpoint, the settings secret display, the admin test and the SPA headers. The keys below
 * are fixtures: the tests assert that none of them reaches a response or a log line.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createSettingsStore, FIELDS, type FieldDef, parseFieldValue, type SettingsStore } from "../src/settings/index.js";
import { checkAudio, MAX_AUDIO_BYTES, serviceBase, silenceWav, VOICE_AUDIO_MIME_TYPES } from "../src/voice.js";

// ---- fake speech service (OpenAI-compatible) -------------------------------------------------

type SpeechMode = "ok" | "unauthorized" | "too-large" | "rate-limited" | "server-error" | "not-found" | "bad-json";

interface Seen {
    path: string;
    authorization: string | undefined;
    fields: Record<string, string>;
    file: { name: string; type: string; size: number; head: Buffer } | null;
}

interface Speech {
    /** Base address including the version path, as the settings expect it. */
    url: string;
    mode: SpeechMode;
    text: string;
    seen: Seen[];
    close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
}

async function startSpeech(): Promise<Speech> {
    const up: Speech = { url: "", mode: "ok", text: "", seen: [], close: async () => undefined };
    const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const contentType = String(req.headers["content-type"] ?? "");
        const seen: Seen = { path: req.url ?? "", authorization: req.headers.authorization, fields: {}, file: null };
        if (contentType.startsWith("multipart/form-data")) {
            // The Fetch API parses the multipart body exactly as an upstream service would.
            const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": contentType } }).formData();
            for (const [name, value] of form.entries()) {
                if (typeof value === "string") seen.fields[name] = value;
                else {
                    seen.file = { name: value.name, type: value.type, size: value.size, head: Buffer.from(await value.slice(0, 16).arrayBuffer()) };
                }
            }
        }
        up.seen.push(seen);
        switch (up.mode) {
            case "unauthorized":
                // The upstream echoes the key on purpose: the app must not pass its text on.
                sendJson(res, 401, { error: { type: "invalid_request_error", message: `Incorrect API key provided: ${seen.authorization ?? "none"}` } });
                return;
            case "too-large":
                sendJson(res, 413, { error: { type: "invalid_request_error", message: "file too large" } });
                return;
            case "rate-limited":
                sendJson(res, 429, { error: { type: "rate_limit_error", message: "slow down" } });
                return;
            case "server-error":
                sendJson(res, 500, { error: { type: "server_error", message: "boom" } });
                return;
            case "not-found":
                sendJson(res, 404, { error: { type: "invalid_request_error", message: "model not found" } });
                return;
            case "bad-json":
                res.writeHead(200, { "content-type": "text/plain" });
                res.end("це не JSON");
                return;
            default:
                sendJson(res, 200, { text: up.text });
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    up.url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    up.close = async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return up;
}

// ---- fake Anthropic upstream (the polish) -------------------------------------------------------

interface Anthropic {
    url: string;
    mode: "ok" | "unauthorized";
    reply: string;
    bodies: { model: string; system: string; messages: { role: string; content: string }[]; max_tokens: number; key: string | undefined }[];
    close(): Promise<void>;
}

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

async function startAnthropic(): Promise<Anthropic> {
    const up: Anthropic = { url: "", mode: "ok", reply: "", bodies: [], close: async () => undefined };
    const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Anthropic["bodies"][number];
        up.bodies.push({ ...body, key: req.headers["x-api-key"] as string | undefined });
        if (up.mode === "unauthorized") {
            sendJson(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
            return;
        }
        // Two text deltas, so the reader joins more than one piece.
        const cut = Math.ceil(up.reply.length / 2);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
            [
                sse("message_start", { type: "message_start", message: { model: body.model, usage: { input_tokens: 40, output_tokens: 1 } } }),
                sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: up.reply.slice(0, cut) } }),
                sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: up.reply.slice(cut) } }),
                sse("message_stop", { type: "message_stop" }),
            ].join(""),
        );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    up.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    up.close = async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return up;
}

// ---- keys and environment ----------------------------------------------------------------------

const OPENAI_KEY = "sk-proj-VOICE-SECRET-0a1b2c3d4e"; // database value (hint …3d4e)
const ENV_OPENAI_KEY = "sk-env-OPENAI-ENVKEY-9988"; // OPENAI_API_KEY (hint …9988)
const LOCAL_KEY = "local-LOCALKEY-secret-7766"; // local service key (hint …7766)
const AI_KEY = "sk-ant-voice-AIKEY-5544"; // ANTHROPIC_API_KEY for the polish
const ALL_KEYS = [OPENAI_KEY, ENV_OPENAI_KEY, LOCAL_KEY, AI_KEY];
const ADMIN_EMAIL = "admin@voice.test";
const ADMIN_PASSWORD = "admin-pass-123";
const FAST_MODEL = "claude-haiku-5-5"; // ai.writeModel default: the fast model the polish uses

/** The one environment object the store reads. Mutated in place. */
const testEnv: NodeJS.ProcessEnv = {};
let speech: Speech;
let anthropic: Anthropic;

function setEnv(patch: NodeJS.ProcessEnv = {}): void {
    for (const k of Object.keys(testEnv)) delete testEnv[k];
    Object.assign(testEnv, { ANTHROPIC_API_KEY: AI_KEY, AI_BASE_URL: anthropic.url }, patch);
}

const logs: string[] = [];
let dataDir: string;
let db: Db;
let store: SettingsStore;
let app: FastifyInstance;
let webApp: FastifyInstance | undefined;
let webDir: string;
let adminCookie: string;
let seq = 0;

const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

// ---- fixtures ------------------------------------------------------------------------------------

const WEBM_HEAD = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]); // EBML header
const WEBM = Buffer.concat([WEBM_HEAD, Buffer.alloc(512, 0x42)]);
const WAV = silenceWav(0.1);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

interface Part {
    name: string;
    value?: string;
    file?: { name: string; mime: string; data: Buffer };
}

/** A multipart/form-data body: text fields and at most one file. */
function formBody(parts: Part[]): { body: Buffer; contentType: string } {
    const boundary = `----voice${uid("b")}`;
    const chunks: Buffer[] = [];
    for (const p of parts) {
        if (p.file) {
            chunks.push(
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.file.name}"\r\nContent-Type: ${p.file.mime}\r\n\r\n`, "utf8"),
                p.file.data,
                Buffer.from("\r\n", "utf8"),
            );
        } else {
            chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value ?? ""}\r\n`, "utf8"));
        }
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

const audioPart = (data: Buffer, mime = "audio/webm", name = "dictation.webm"): Part => ({ name: "audio", file: { name, mime, data } });

interface Auth {
    cookie?: string;
    token?: string;
}

function call(method: string, url: string, auth: Auth = {}, payload?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method: method as "GET", url, headers, payload: payload as string | undefined });
}

function transcribe(auth: Auth, parts: Part[]) {
    const form = formBody(parts);
    const headers: Record<string, string> = { "content-type": form.contentType };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    return app.inject({ method: "POST", url: "/api/voice/transcribe", headers, payload: form.body });
}

async function login(email: string, password: string): Promise<string> {
    const res = await call("POST", "/api/auth/login", {}, { email, password });
    const raw = res.headers["set-cookie"];
    const header = Array.isArray(raw) ? raw[0] : (raw ?? "");
    const match = /wrz_session=([^;]+)/.exec(header);
    return match ? `wrz_session=${match[1]}` : "";
}

async function makeUser(): Promise<{ id: string; cookie: string }> {
    const email = `${uid("voice")}@voice.test`;
    const created = await call("POST", "/api/admin/users", { cookie: adminCookie }, { email, name: "Диктант", password: "password-123" });
    expect(created.statusCode).toBe(201);
    return { id: created.json().id as string, cookie: await login(email, "password-123") };
}

async function makeAgentToken(): Promise<string> {
    const agent = await call("POST", "/api/admin/agents", { cookie: adminCookie }, { name: uid("agent") });
    expect(agent.statusCode).toBe(201);
    const tok = await call("POST", `/api/admin/agents/${agent.json().id}/tokens`, { cookie: adminCookie }, { name: "main", maxLevel: "read" });
    expect(tok.statusCode).toBe(201);
    return tok.json().token as string;
}

/** Admin patch of settings. */
function patch(values: Record<string, unknown>) {
    return call("PATCH", "/api/admin/settings", { cookie: adminCookie }, { values });
}

/** The working configuration: OpenAI with the database key, pointed at the fake speech service. */
const configured = (): Record<string, unknown> => ({
    "voice.provider": "openai",
    "voice.openaiApiKey": OPENAI_KEY,
    "voice.openaiBaseUrl": speech.url,
    "voice.openaiModel": "gpt-4o-mini-transcribe",
    "voice.language": "uk",
});

const VOICE_KEYS = FIELDS.filter((f) => f.section === "voice").map((f) => f.key);

const lastSeen = (): Seen => speech.seen[speech.seen.length - 1];

/** Everything the server wrote to the error log, joined. */
const errorLog = (spy: { mock: { calls: unknown[][] } }): string => spy.mock.calls.flat().map(String).join("\n");

function field(view: { sections: { fields: { key: string }[] }[] }, key: string): Record<string, unknown> | undefined {
    for (const section of view.sections) for (const f of section.fields) if (f.key === key) return f as Record<string, unknown>;
    return undefined;
}

// ---- setup -------------------------------------------------------------------------------------

beforeAll(async () => {
    speech = await startSpeech();
    anthropic = await startAnthropic();
    dataDir = mkdtempSync(join(tmpdir(), "wrz-voice-"));
    webDir = mkdtempSync(join(tmpdir(), "wrz-voice-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>WikiRazom</title><p>SPA</p>");
    setEnv();
    db = await openDb({ pgliteDir: "memory" });
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        newId(),
        ADMIN_EMAIL,
        "Адмін",
        await hashPassword(ADMIN_PASSWORD),
    ]);
    store = await createSettingsStore(db, { dataDir, env: testEnv, log: (m) => logs.push(m) });
    app = await buildApp({ db, settings: store });
    adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
}, 60_000);

afterAll(async () => {
    vi.restoreAllMocks();
    await webApp?.close();
    await app?.close();
    await db?.close();
    await speech?.close();
    await anthropic?.close();
    for (const dir of [dataDir, webDir]) if (dir) rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    setEnv();
    logs.length = 0;
    speech.mode = "ok";
    speech.text = "Тестовий текст диктування";
    speech.seen.length = 0;
    anthropic.mode = "ok";
    anthropic.reply = "Купити молоко.\n\n- молоко\n- хліб";
    anthropic.bodies.length = 0;
    await db.query("DELETE FROM settings WHERE key = ANY($1::text[])", [[...VOICE_KEYS, "ai.apiKey"]]);
    await store.reload();
    const res = await patch(configured());
    expect(res.statusCode).toBe(200);
});

// ---- registry ----------------------------------------------------------------------------------

describe("registry: the voice section", () => {
    const def = (key: string): FieldDef => FIELDS.find((f) => f.key === key) as FieldDef;

    it("exposes the client switches and keeps every secret and server setting in the admin scope", () => {
        const client = FIELDS.filter((f) => f.section === "voice" && f.scope === "client").map((f) => f.key);
        expect(client.sort()).toEqual(["voice.aiPolish", "voice.enabled", "voice.language", "voice.maxSeconds", "voice.provider"]);
        for (const f of FIELDS as readonly FieldDef[]) {
            if (f.section === "voice" && f.type === "secret") expect(f.scope).toBe("admin");
        }
        expect(def("voice.openaiApiKey")).toMatchObject({ type: "secret", env: "OPENAI_API_KEY", default: null });
        expect(def("voice.localApiKey")).toMatchObject({ type: "secret", default: null });
    });

    it("offers the providers, OpenAI models and languages of the contract", () => {
        const optionValues = (key: string): string[] =>
            (def(key) as unknown as { options: readonly { value: string }[] }).options.map((o) => o.value);
        expect(optionValues("voice.provider")).toEqual(["openai", "local", "browser"]);
        expect(optionValues("voice.openaiModel")).toEqual(["gpt-4o-mini-transcribe", "gpt-4o-transcribe", "gpt-transcribe", "whisper-1"]);
        expect(def("voice.openaiModel").default).toBe("gpt-4o-mini-transcribe");
        expect(optionValues("voice.language")).toEqual(["auto", "uk", "en", "pl", "de"]);
    });

    it("validates the endpoint addresses and refuses credentials inside them", () => {
        const ok = (key: string, value: string) => parseFieldValue(def(key), value).ok;
        expect(ok("voice.openaiBaseUrl", "https://api.openai.com/v1")).toBe(true);
        expect(ok("voice.openaiBaseUrl", "")).toBe(false);
        expect(ok("voice.openaiBaseUrl", "ftp://api.openai.com/v1")).toBe(false);
        expect(ok("voice.openaiBaseUrl", "https://u:p@api.openai.com/v1")).toBe(false);
        expect(ok("voice.localUrl", "")).toBe(true);
        expect(ok("voice.localUrl", "http://localhost:8000/v1")).toBe(true);
        expect(ok("voice.localUrl", "http://192.168.1.20:8000/v1")).toBe(true);
        expect(ok("voice.localUrl", "http://user:secret@localhost:8000/v1")).toBe(false);
        expect(ok("voice.localUrl", "http://localhost:8000/v1@evil.test")).toBe(true);
    });

    it("lists the voice vocabulary limit and the request limit within their ranges", () => {
        expect(parseFieldValue(def("voice.maxSeconds"), 9).ok).toBe(false);
        expect(parseFieldValue(def("voice.maxSeconds"), 900).ok).toBe(true);
        expect(parseFieldValue(def("voice.requestsPerHour"), 0).ok).toBe(false);
        expect(parseFieldValue(def("voice.vocabulary"), "x".repeat(2001)).ok).toBe(false);
    });

    it("accepts exactly the six audio types the transcription endpoint takes", () => {
        expect([...VOICE_AUDIO_MIME_TYPES].sort()).toEqual(
            ["audio/mp4", "audio/mpeg", "audio/ogg", "audio/webm", "audio/wav", "audio/x-wav"].sort(),
        );
    });
});

// ---- transcription ---------------------------------------------------------------------------

describe("transcribe: the request sent to the speech service", () => {
    it("sends the file, model, language and prompt as multipart, with the key as a Bearer token", async () => {
        await patch({ "voice.vocabulary": "WikiRazom, Ростик, Флюгскай" });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "context", value: "Розклад змін" }]);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            text: "Тестовий текст диктування",
            provider: "openai",
            model: "gpt-4o-mini-transcribe",
            durationMs: expect.any(Number),
            polished: false,
        });

        const sent = lastSeen();
        expect(sent.path).toBe("/v1/audio/transcriptions");
        expect(sent.authorization).toBe(`Bearer ${OPENAI_KEY}`);
        expect(sent.fields.model).toBe("gpt-4o-mini-transcribe");
        expect(sent.fields.language).toBe("uk");
        expect(sent.fields.response_format).toBe("json");
        expect(sent.fields.prompt).toBe("WikiRazom, Ростик, Флюгскай. Розклад змін");
        expect(sent.file).toMatchObject({ name: "audio.webm", type: "audio/webm", size: WEBM.length });
        expect(sent.file?.head.equals(WEBM.subarray(0, 16))).toBe(true);
    });

    it("lets the request name the language, and omits the language field for auto", async () => {
        const user = await makeUser();
        await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "language", value: "pl" }]);
        expect(lastSeen().fields.language).toBe("pl");

        await patch({ "voice.language": "auto" });
        await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(lastSeen().fields.language).toBeUndefined();
        expect(lastSeen().fields.prompt).toBeUndefined();
    });

    it("uses the OPENAI_API_KEY environment variable when the database holds no key", async () => {
        setEnv({ OPENAI_API_KEY: ENV_OPENAI_KEY });
        await patch({ "voice.openaiApiKey": null });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(200);
        expect(lastSeen().authorization).toBe(`Bearer ${ENV_OPENAI_KEY}`);
    });

    it("refuses OpenAI without a key, before anything is sent", async () => {
        await patch({ "voice.openaiApiKey": null });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe("voice_not_configured");
        expect(speech.seen.length).toBe(0);
    });

    it("local provider needs no key: no Authorization header, the local model and the local address", async () => {
        await patch({ "voice.provider": "local", "voice.localUrl": speech.url, "voice.localModel": "whisper-1", "voice.localApiKey": null });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ provider: "local", model: "whisper-1", polished: false });
        expect(lastSeen().path).toBe("/v1/audio/transcriptions");
        expect(lastSeen().authorization).toBeUndefined();
        expect(lastSeen().fields.model).toBe("whisper-1");
    });

    it("sends the local key when one is set, and never the OpenAI key", async () => {
        await patch({ "voice.provider": "local", "voice.localUrl": speech.url, "voice.localModel": "whisper-1", "voice.localApiKey": LOCAL_KEY });
        const user = await makeUser();
        await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(lastSeen().authorization).toBe(`Bearer ${LOCAL_KEY}`);
        expect(JSON.stringify(speech.seen)).not.toContain(OPENAI_KEY);
    });

    it("refuses a local address with credentials when saving, and an unset local address answers 503", async () => {
        const withCredentials = speech.url.replace("http://", "http://user:pw@");
        // One bad value rejects the whole save: the provider does not change either.
        const saved = await patch({ "voice.provider": "local", "voice.localUrl": withCredentials });
        expect(saved.statusCode).toBe(400);
        expect(store.get("voice.provider")).toBe("openai");
        expect(store.get("voice.localUrl")).toBe("");

        await patch({ "voice.provider": "local", "voice.localUrl": null });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(503);
        expect(res.json().error).toEqual({ code: "voice_not_configured", message: "Адресу локального транскрибатора не задано" });
        expect(speech.seen.length).toBe(0);
    });

    it("keeps the address parser strict: only http(s) without credentials", () => {
        expect(serviceBase("http://localhost:8000/v1/")).toBe("http://localhost:8000/v1");
        expect(serviceBase("https://api.openai.com/v1")).toBe("https://api.openai.com/v1");
        expect(() => serviceBase("ftp://example.test/v1")).toThrow();
        expect(() => serviceBase("http://u:p@example.test/v1")).toThrow();
        expect(() => serviceBase("не адреса")).toThrow();
    });
});

describe("transcribe: request checks", () => {
    it("refuses agents with 403 and sends nothing", async () => {
        const token = await makeAgentToken();
        const res = await transcribe({ token }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.message).toBe("Диктування доступне лише людям");
        expect(speech.seen.length).toBe(0);
    });

    it("refuses an anonymous request with 401", async () => {
        const res = await transcribe({}, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(401);
    });

    it("answers 403 when dictation is switched off", async () => {
        await patch({ "voice.enabled": false });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.message).toBe("Диктування вимкнено");
        expect(speech.seen.length).toBe(0);
    });

    it("answers 400 for the browser provider: the page recognises speech itself", async () => {
        await patch({ "voice.provider": "browser" });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("bad_request");
        expect(speech.seen.length).toBe(0);
    });

    it("answers 429 once the user has used the hourly limit", async () => {
        await patch({ "voice.requestsPerHour": 2 });
        const user = await makeUser();
        expect((await transcribe({ cookie: user.cookie }, [audioPart(WEBM)])).statusCode).toBe(200);
        expect((await transcribe({ cookie: user.cookie }, [audioPart(WEBM)])).statusCode).toBe(200);
        const third = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(third.statusCode).toBe(429);
        expect(third.json().error.code).toBe("rate_limited");
        expect(speech.seen.length).toBe(2);
    });

    it("answers 400 when the request is not multipart or has no audio field", async () => {
        const user = await makeUser();
        const asJson = await call("POST", "/api/voice/transcribe", { cookie: user.cookie }, { text: "x" });
        expect(asJson.statusCode).toBe(400);
        const wrongField = await transcribe({ cookie: user.cookie }, [{ name: "file", file: { name: "a.webm", mime: "audio/webm", data: WEBM } }]);
        expect(wrongField.statusCode).toBe(400);
        const none = await transcribe({ cookie: user.cookie }, [{ name: "language", value: "uk" }]);
        expect(none.statusCode).toBe(400);
        expect(speech.seen.length).toBe(0);
    });

    it("answers 400 for a language outside the list and for a polish flag that is not 0 or 1", async () => {
        const user = await makeUser();
        const badLang = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "language", value: "fr" }]);
        expect(badLang.statusCode).toBe(400);
        const badPolish = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "yes" }]);
        expect(badPolish.statusCode).toBe(400);
        expect(speech.seen.length).toBe(0);
    });
});

describe("transcribe: audio types (declared type and magic bytes)", () => {
    it.each([
        ["audio/webm", WEBM],
        ["audio/webm;codecs=opus", WEBM],
        ["audio/ogg", Buffer.concat([Buffer.from("OggS"), Buffer.alloc(64, 1)])],
        ["audio/mp4", Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypM4A "), Buffer.alloc(64, 2)])],
        ["audio/mpeg", Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64, 3)])],
        ["audio/mpeg", Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0])],
        ["audio/wav", WAV],
        ["audio/x-wav", WAV],
    ])("accepts %s with matching bytes", async (mime, data) => {
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(data, mime, "clip.bin")]);
        expect(res.statusCode).toBe(200);
    });

    it("refuses a declared type whose bytes do not match, with 400 and no upstream call", async () => {
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(Buffer.from("hello world"), "audio/webm")]);
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toBe("Вміст аудіо не відповідає типу audio/webm");
        const wavAsWebm = await transcribe({ cookie: user.cookie }, [audioPart(WAV, "audio/webm")]);
        expect(wavAsWebm.statusCode).toBe(400);
        expect(speech.seen.length).toBe(0);
    });

    it("refuses a type that is not on the list", async () => {
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(PNG, "image/png", "a.png")]);
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toBe("Тип аудіо не дозволено: image/png");
        expect(speech.seen.length).toBe(0);
    });

    it("refuses an empty file", async () => {
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(Buffer.alloc(0), "audio/webm")]);
        expect(res.statusCode).toBe(400);
    });

    it("the pure check reports the same rules without a request", () => {
        expect(checkAudio("audio/webm; codecs=opus", WEBM).mime).toBe("audio/webm");
        expect(() => checkAudio("audio/webm", Buffer.from("text"))).toThrow();
    });

    it("answers 413 for a file above 25 MB, before the speech service is called", async () => {
        const user = await makeUser();
        const big = Buffer.concat([WEBM_HEAD, Buffer.alloc(MAX_AUDIO_BYTES + 1 - WEBM_HEAD.length)]);
        const res = await transcribe({ cookie: user.cookie }, [audioPart(big)]);
        expect(res.statusCode).toBe(413);
        expect(res.json().error.code).toBe("too_large");
        expect(speech.seen.length).toBe(0);
    });
});

describe("transcribe: upstream errors", () => {
    it("maps 401 to 502 without the key or the upstream text, and logs only the status and error type", async () => {
        speech.mode = "unauthorized";
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const user = await makeUser();
            const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
            expect(res.statusCode).toBe(502);
            expect(res.json()).toEqual({ error: { code: "voice_upstream", message: "Сервіс розпізнавання відхилив ключ" } });
            expect(res.body).not.toContain(OPENAI_KEY);
            expect(res.body).not.toContain("Incorrect API key");
            const logged = errorLog(spy);
            expect(logged).toContain("HTTP 401");
            expect(logged).toContain("invalid_request_error");
            expect(logged).not.toContain(OPENAI_KEY);
        } finally {
            spy.mockRestore();
        }
    });

    it.each([
        ["rate-limited", 429, "rate_limited", "Сервіс розпізнавання перевантажений, спробуйте пізніше"],
        ["too-large", 413, "too_large", "Аудіо завелике для сервісу розпізнавання"],
        ["not-found", 502, "voice_upstream", "Модель gpt-4o-mini-transcribe недоступна для цього сервісу"],
        ["server-error", 502, "voice_upstream", "Сервіс розпізнавання тимчасово недоступний, спробуйте пізніше"],
        ["bad-json", 502, "voice_upstream", "Сервіс розпізнавання повернув некоректну відповідь"],
    ] as const)("maps the %s upstream answer to %i", async (mode, status, code, message) => {
        speech.mode = mode;
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const user = await makeUser();
            const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
            expect(res.statusCode).toBe(status);
            expect(res.json().error).toEqual({ code, message });
            expect(errorLog(spy)).not.toContain(OPENAI_KEY);
        } finally {
            spy.mockRestore();
        }
    });

    it("writes no audit row when the transcript is not delivered", async () => {
        speech.mode = "server-error";
        const user = await makeUser();
        const before = await db.one<{ n: string }>("SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'voice.transcribe'");
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            expect((await transcribe({ cookie: user.cookie }, [audioPart(WEBM)])).statusCode).toBe(502);
        } finally {
            spy.mockRestore();
        }
        const after = await db.one<{ n: string }>("SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'voice.transcribe'");
        expect(after?.n).toBe(before?.n);
    });
});

// ---- AI polish -----------------------------------------------------------------------------------

describe("transcribe: AI polish", () => {
    it("runs the transcript through the fast model and returns the polished text", async () => {
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "1" }]);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ text: anthropic.reply, provider: "openai", polished: true });

        expect(anthropic.bodies.length).toBe(1);
        const sent = anthropic.bodies[0];
        expect(sent.model).toBe(FAST_MODEL);
        expect(sent.key).toBe(AI_KEY);
        expect(sent.system).toContain("редактор розшифровок голосового диктування");
        expect(sent.system).toContain("Поверни ЛИШЕ оброблений текст у Markdown");
        expect(sent.messages.at(-1)?.content).toBe(`<transcript>\n${speech.text}\n</transcript>`);
        expect(JSON.stringify(sent)).not.toContain(OPENAI_KEY);
    });

    it("follows the workspace setting when the request leaves polish out, and an explicit 0 wins over it", async () => {
        await patch({ "voice.aiPolish": true });
        const user = await makeUser();
        const fromSetting = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(fromSetting.json().polished).toBe(true);
        expect(anthropic.bodies.length).toBe(1);

        const explicitOff = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "0" }]);
        expect(explicitOff.json()).toMatchObject({ text: speech.text, polished: false });
        expect(anthropic.bodies.length).toBe(1);
    });

    it("keeps the raw transcript when the AI call fails, so dictation still succeeds", async () => {
        anthropic.mode = "unauthorized";
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            const user = await makeUser();
            const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "1" }]);
            expect(res.statusCode).toBe(200);
            expect(res.json()).toMatchObject({ text: speech.text, polished: false });
            expect(errorLog(spy)).not.toContain(AI_KEY);
        } finally {
            spy.mockRestore();
        }
    });

    it("skips the polish without AI: raw transcript and polished false, no AI call", async () => {
        setEnv({ ANTHROPIC_API_KEY: "" });
        const user = await makeUser();
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "1" }]);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ text: speech.text, polished: false });
        expect(anthropic.bodies.length).toBe(0);
    });
});

// ---- audit -----------------------------------------------------------------------------------

describe("audit", () => {
    it("writes one row per delivered transcript with metadata only, never the text", async () => {
        const user = await makeUser();
        const before = await db.one<{ n: string }>("SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'voice.transcribe'");
        const res = await transcribe({ cookie: user.cookie }, [audioPart(WEBM), { name: "polish", value: "1" }]);
        expect(res.statusCode).toBe(200);
        const after = await db.one<{ n: string }>("SELECT COUNT(*)::text AS n FROM audit_log WHERE action = 'voice.transcribe'");
        expect(Number(after?.n) - Number(before?.n)).toBe(1);

        const row = await db.one<{ actor_type: string; actor_id: string; resource_type: string | null; detail: Record<string, unknown> }>(
            "SELECT actor_type, actor_id, resource_type, detail FROM audit_log WHERE action = 'voice.transcribe' ORDER BY id DESC LIMIT 1",
        );
        expect(row).toMatchObject({ actor_type: "user", actor_id: user.id, resource_type: null });
        expect(Object.keys(row?.detail ?? {}).sort()).toEqual(["bytes", "durationMs", "model", "polished", "provider"]);
        expect(row?.detail).toMatchObject({ provider: "openai", model: "gpt-4o-mini-transcribe", bytes: WEBM.length, polished: true });
        const stored = JSON.stringify(row);
        expect(stored).not.toContain(speech.text);
        expect(stored).not.toContain(anthropic.reply.slice(0, 12));
        for (const key of ALL_KEYS) expect(stored).not.toContain(key);
    });
});

// ---- status ------------------------------------------------------------------------------------

describe("status", () => {
    it("reports enabled, provider, maxSeconds, language and configured to a signed-in person, without secrets", async () => {
        const user = await makeUser();
        const res = await call("GET", "/api/voice/status", { cookie: user.cookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ enabled: true, provider: "openai", maxSeconds: 300, language: "uk", configured: true });
        for (const key of ALL_KEYS) expect(res.body).not.toContain(key);
    });

    it("reports configured false while the provider lacks its key, address or model, and true once they are set", async () => {
        const user = await makeUser();
        const status = async () => (await call("GET", "/api/voice/status", { cookie: user.cookie })).json();

        await patch({ "voice.openaiApiKey": null });
        expect(await status()).toMatchObject({ enabled: true, provider: "openai", configured: false });
        // The transcription answers the same way: nothing is sent while the status says not configured.
        const refused = await transcribe({ cookie: user.cookie }, [audioPart(WEBM)]);
        expect(refused.statusCode).toBe(503);
        expect(speech.seen.length).toBe(0);

        await patch({ "voice.openaiApiKey": OPENAI_KEY });
        expect(await status()).toMatchObject({ provider: "openai", configured: true });

        await patch({ "voice.provider": "local", "voice.localUrl": null });
        expect(await status()).toMatchObject({ provider: "local", configured: false });
        await patch({ "voice.localUrl": speech.url });
        expect(await status()).toMatchObject({ provider: "local", configured: true });
    });

    it("reports the browser provider as configured without any key, because it needs nothing from the server", async () => {
        const user = await makeUser();
        await patch({ "voice.provider": "browser", "voice.openaiApiKey": null });
        expect(await (await call("GET", "/api/voice/status", { cookie: user.cookie })).json()).toMatchObject({
            provider: "browser",
            configured: true,
        });
    });

    it("refuses agents with 403 and anonymous requests with 401", async () => {
        const token = await makeAgentToken();
        expect((await call("GET", "/api/voice/status", { token })).statusCode).toBe(403);
        expect((await call("GET", "/api/voice/status", {})).statusCode).toBe(401);
    });
});

// ---- settings: secrets and client view ---------------------------------------------------------

describe("settings: secret display", () => {
    it("shows the database key only as set, with its hint and source, and never the value", async () => {
        const view = await call("GET", "/api/admin/settings", { cookie: adminCookie });
        expect(view.statusCode).toBe(200);
        expect(field(view.json(), "voice.openaiApiKey")).toMatchObject({ secret: true, set: true, hint: "…3d4e", source: "db" });
        expect(view.body).not.toContain(OPENAI_KEY);
    });

    it("shows an environment key as set from the environment, and reports OPENAI_API_KEY as its variable", async () => {
        setEnv({ OPENAI_API_KEY: ENV_OPENAI_KEY });
        await patch({ "voice.openaiApiKey": null });
        const view = await call("GET", "/api/admin/settings", { cookie: adminCookie });
        expect(field(view.json(), "voice.openaiApiKey")).toMatchObject({ set: true, hint: "…9988", source: "env", envVar: "OPENAI_API_KEY" });
        expect(view.body).not.toContain(ENV_OPENAI_KEY);
    });

    it("keeps every secret and the admin-only fields out of the client view", async () => {
        const user = await makeUser();
        const res = await call("GET", "/api/settings/client", { cookie: user.cookie });
        expect(res.statusCode).toBe(200);
        const values = res.json().values as Record<string, unknown>;
        expect(values).toMatchObject({ "voice.enabled": true, "voice.provider": "openai", "voice.language": "uk", "voice.maxSeconds": 300 });
        expect("voice.openaiApiKey" in values).toBe(false);
        expect("voice.openaiBaseUrl" in values).toBe(false);
        expect(res.body).not.toContain(OPENAI_KEY);
    });

    it("refuses an address with credentials and a non-http address when saving", async () => {
        const withCredentials = await patch({ "voice.localUrl": "http://user:pw@localhost:8000/v1" });
        expect(withCredentials.statusCode).toBe(400);
        const notHttp = await patch({ "voice.openaiBaseUrl": "ftp://api.openai.com/v1" });
        expect(notHttp.statusCode).toBe(400);
    });
});

// ---- admin test ----------------------------------------------------------------------------------

describe("admin test: voice", () => {
    it("sends one second of silence as WAV to the configured provider and answers with the model", async () => {
        const res = await call("POST", "/api/admin/settings/test/voice", { cookie: adminCookie });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true, message: "Модель gpt-4o-mini-transcribe відповідає" });
        expect(lastSeen().file).toMatchObject({ name: "audio.wav", type: "audio/wav" });
        expect(lastSeen().file?.head.subarray(0, 4).toString("latin1")).toBe("RIFF");
        expect(lastSeen().fields.language).toBeUndefined();
        expect(res.body).not.toContain(OPENAI_KEY);
    });

    it("reports a rejected key without the upstream text", async () => {
        speech.mode = "unauthorized";
        const res = await call("POST", "/api/admin/settings/test/voice", { cookie: adminCookie });
        expect(res.json()).toEqual({ ok: false, message: "Сервіс розпізнавання відхилив ключ" });
        expect(res.body).not.toContain("Incorrect API key");
        expect(res.body).not.toContain(OPENAI_KEY);
    });

    it("says so when OpenAI has no key, and answers for the browser provider without a call", async () => {
        await patch({ "voice.openaiApiKey": null });
        const noKey = await call("POST", "/api/admin/settings/test/voice", { cookie: adminCookie });
        expect(noKey.json()).toEqual({ ok: false, message: "Ключ OpenAI не задано: додайте його в налаштуваннях голосу" });

        await patch({ "voice.provider": "browser" });
        const browser = await call("POST", "/api/admin/settings/test/voice", { cookie: adminCookie });
        expect(browser.json().ok).toBe(true);
        expect(speech.seen.length).toBe(0);
    });

    it("tests the local provider with its own model, and refuses non-admins", async () => {
        await patch({ "voice.provider": "local", "voice.localUrl": speech.url, "voice.localModel": "whisper-1" });
        const res = await call("POST", "/api/admin/settings/test/voice", { cookie: adminCookie });
        expect(res.json()).toEqual({ ok: true, message: "Модель whisper-1 відповідає" });
        expect(lastSeen().authorization).toBeUndefined();

        const user = await makeUser();
        expect((await call("POST", "/api/admin/settings/test/voice", { cookie: user.cookie })).statusCode).toBe(403);
    });
});

describe("silence WAV", () => {
    it("is a valid one-second 16 kHz mono 16-bit file of zeros", () => {
        const wav = silenceWav();
        expect(wav.subarray(0, 4).toString("latin1")).toBe("RIFF");
        expect(wav.subarray(8, 12).toString("latin1")).toBe("WAVE");
        expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
        expect(wav.readUInt16LE(22)).toBe(1); // mono
        expect(wav.readUInt32LE(24)).toBe(16_000);
        expect(wav.readUInt16LE(34)).toBe(16);
        expect(wav.readUInt32LE(40)).toBe(32_000);
        expect(wav.subarray(44).every((b) => b === 0)).toBe(true);
    });
});

// ---- headers of the SPA shell ------------------------------------------------------------------

describe("headers: the SPA shell", () => {
    it("sends Permissions-Policy and the blob media source on the SPA page, and nothing of the kind on API JSON", async () => {
        webApp = await buildApp({ db, settings: store, webDist: webDir });
        const page = await webApp.inject({ method: "GET", url: "/" });
        expect(page.statusCode).toBe(200);
        expect(page.headers["permissions-policy"]).toBe("microphone=(self), camera=(), geolocation=(), payment=()");
        expect(String(page.headers["content-security-policy"])).toContain("media-src 'self' blob:");

        const api = await webApp.inject({ method: "GET", url: "/api/health" });
        expect(api.headers["permissions-policy"]).toBeUndefined();
    });
});

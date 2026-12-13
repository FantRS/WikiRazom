import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SlidingWindowLimiter } from "../ai.js";
import { VOICE_LANGUAGE_IDS } from "../settings/registry.js";
import { type SettingsStore, settingsFor } from "../settings/store.js";
import { type Actor, AppError, badRequest, forbidden } from "../types.js";
import {
    checkAudio,
    MAX_AUDIO_BYTES,
    polishTranscript,
    targetFor,
    transcribe,
    voiceConfigured,
    voiceSettings,
    voiceStatus,
    writeVoiceAudit,
} from "../voice.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

/** Text fields of the multipart request. Empty values count as absent. */
const fieldsBody = z.object({
    language: z.string().max(10).optional(),
    context: z.string().max(300).optional(),
    polish: z.enum(["0", "1"]).optional(),
});

interface Upload {
    mime: string;
    data: Buffer;
    fields: Record<string, string>;
}

/**
 * Voice dictation endpoints (docs/settings.md, voice section). Humans only: the transcript is typed text for a person's
 * page, and agents have no dictation. Every setting is read from the store on each request.
 */
export function registerVoiceRoutes(app: FastifyInstance, ctx: RouteCtx, store: SettingsStore = settingsFor(ctx.db)): void {
    const limiter = new SlidingWindowLimiter();

    app.get("/api/voice/status", async (req) => {
        humanOf(req);
        await store.ready;
        const settings = voiceSettings(store);
        return voiceStatus(settings, voiceConfigured(store, settings.provider));
    });

    app.post("/api/voice/transcribe", async (req, reply) => {
        const actor = humanOf(req);
        await store.ready;
        const settings = voiceSettings(store);
        if (!settings.enabled) throw forbidden("Диктування вимкнено");
        const provider = settings.provider;
        if (provider === "browser") {
            throw badRequest("Розпізнавання в браузері не потребує серверного запиту: звук обробляє сторінка");
        }
        if (!limiter.take(actor.id, settings.requestsPerHour)) {
            throw new AppError(429, "rate_limited", "Забагато запитів до диктування, спробуйте пізніше");
        }

        const upload = await readUpload(req);
        const fields = parseWith(fieldsBody, upload.fields);
        if (fields.language !== undefined && !VOICE_LANGUAGE_IDS.includes(fields.language)) {
            throw badRequest(`Поле «language»: допустимі значення — ${VOICE_LANGUAGE_IDS.join(", ")}`);
        }
        const audio = checkAudio(upload.mime, upload.data);
        const target = targetFor(store, provider);

        // The polish flag: an explicit "1" or "0" from the page wins; without it the workspace setting applies.
        const language = fields.language ?? settings.language;
        const wantPolish = fields.polish === undefined ? settings.aiPolish : fields.polish === "1";
        // Vocabulary terms first, then the page title: both are hints, the decoder reads them as text before the audio.
        const prompt = [settings.vocabulary.trim(), fields.context ?? ""].filter((part) => part !== "").join(". ");

        // The browser closed the connection: stop the upstream calls, which are billed.
        const clientGone = new AbortController();
        const onClose = (): void => clientGone.abort();
        reply.raw.once("close", onClose);
        try {
            const result = await transcribe({
                target,
                audio,
                language: language === "auto" ? null : language,
                prompt,
                clientSignal: clientGone.signal,
            });

            let text = result.text;
            let polished = false;
            if (wantPolish) {
                const cleaned = await polishTranscript(store, text, clientGone.signal);
                if (cleaned !== null) {
                    text = cleaned;
                    polished = true;
                }
            }

            // The answer is decided; a failed audit write is logged without any of the content.
            try {
                await writeVoiceAudit(ctx.db, actor, {
                    provider: target.provider,
                    model: target.model,
                    bytes: audio.data.length,
                    durationMs: result.durationMs,
                    polished,
                });
            } catch (err) {
                req.log.error({ err: err instanceof Error ? err.name : "unknown" }, "не вдалося записати аудит диктування");
            }
            return { text, provider: target.provider, model: target.model, durationMs: result.durationMs, polished };
        } finally {
            reply.raw.off("close", onClose);
        }
    });
}

/** Only human users may dictate or read the dictation status. Agents are refused. */
function humanOf(req: FastifyRequest): Extract<Actor, { type: "user" }> {
    const actor = actorOf(req);
    if (actor.type !== "user") throw forbidden("Диктування доступне лише людям");
    return actor;
}

/**
 * Reads the multipart request: exactly one file in the field "audio" (at most MAX_AUDIO_BYTES) and the text fields.
 * The size is enforced while the file is read, so a larger upload is refused without being buffered.
 */
async function readUpload(req: FastifyRequest): Promise<Upload> {
    if (!req.isMultipart()) throw badRequest("Очікується запит multipart/form-data з полем «audio»");
    const tooLarge = () => new AppError(413, "too_large", "Аудіо завелике: максимум 25 МБ");
    const fields: Record<string, string> = {};
    let picked: Upload | null = null;
    let files = 0;
    for await (const part of req.parts({ limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 10 } })) {
        if (part.type === "field") {
            const value = String(part.value).trim();
            if (value !== "") fields[part.fieldname] = value;
            continue;
        }
        files++;
        if (files > 1 || part.fieldname !== "audio") {
            part.file.resume();
            throw badRequest("Очікується один файл у полі «audio»");
        }
        let data: Buffer;
        try {
            data = await part.toBuffer();
        } catch (err) {
            if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") throw tooLarge();
            throw err;
        }
        if (part.file.truncated) throw tooLarge();
        picked = { mime: part.mimetype, data, fields: {} };
    }
    if (!picked) throw badRequest("Аудіо не передано: очікується поле «audio»");
    return { ...picked, fields };
}

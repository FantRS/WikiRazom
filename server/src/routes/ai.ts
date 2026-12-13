import type { ServerResponse } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
    type AiAudit,
    type AiFeature,
    type AiSettings,
    type AiSource,
    AiStreamError,
    aiDisabled,
    aiFeatureDisabled,
    aiFeatureOn,
    aiSettings,
    aiStatus,
    askMessages,
    type ChatMessage,
    isAllowedModel,
    loadPageContext,
    openMessageStream,
    PAGE_ACTIONS,
    pageMessages,
    proposalMessages,
    readMessageStream,
    retrieveForAsk,
    SlidingWindowLimiter,
    WRITE_ACTIONS,
    withWorkspaceInstructions,
    writeAiAudit,
    writeMessages,
} from "../ai.js";
import type { Db } from "../db.js";
import { type SettingsStore, settingsFor } from "../settings/store.js";
import { type Actor, AppError, badRequest, forbidden } from "../types.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

const historyItem = z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(8_000),
});

const askBody = z.object({
    question: z.string().trim().min(1).max(2_000),
    spaceId: z.string().min(1).optional(),
    history: z.array(historyItem).max(10).optional(),
});

const pageBody = z.object({
    action: z.enum(PAGE_ACTIONS),
    question: z.string().trim().min(1).max(2_000).optional(),
});

const writeBody = z.object({
    action: z.enum(WRITE_ACTIONS),
    text: z.string().max(20_000),
    instruction: z.string().max(2_000).optional(),
    pageTitle: z.string().max(300).optional(),
});

const proposalBody = z.object({});

interface PageRoute {
    Params: { pageId: string };
}

interface ProposalRoute {
    Params: { proposalId: string };
}

/**
 * Routes for the AI assistant. Every setting (key, models, limits, feature switches, instructions) is read from the
 * settings store on each request, so a change made in the admin area applies at once.
 */
export function registerAiRoutes(app: FastifyInstance, ctx: RouteCtx, store: SettingsStore = settingsFor(ctx.db)): void {
    const limiter = new SlidingWindowLimiter();

    app.get("/api/ai/status", async (req) => {
        humanOf(req);
        await store.ready;
        return aiStatus(aiSettings(store));
    });

    app.post("/api/ai/ask", async (req, reply) => {
        const actor = humanOf(req);
        const settings = await settingsForFeature(store, "ask");
        const body = parseWith(askBody, req.body);
        const history: ChatMessage[] = (body.history ?? []).map((m) => ({ role: m.role, content: m.content }));
        takeQuota(limiter, actor, settings);
        const context = await retrieveForAsk(ctx.services, actor, body.question, body.spaceId, settings.maxContextPages);
        const prompt = askMessages(body.question, history, context);
        await streamAnswer(req, reply, ctx.db, actor, settings, {
            system: prompt.system,
            messages: prompt.messages,
            model: settings.answerModel,
            sources: context.sources,
            audit: { action: "ai.ask", resourceType: null, resourceId: null, pageIds: context.sources.map((s) => s.pageId) },
        });
    });

    app.post<PageRoute>("/api/ai/page/:pageId", async (req, reply) => {
        const actor = humanOf(req);
        const settings = await settingsForFeature(store, "page");
        const body = parseWith(pageBody, req.body);
        if (body.action === "question" && !body.question) throw badRequest("Для дії «question» потрібне питання");
        takeQuota(limiter, actor, settings);
        const pageCtx = await loadPageContext(ctx.services, actor, req.params.pageId);
        const prompt = pageMessages(pageCtx, body.action, body.question);
        const source: AiSource = {
            n: 1,
            pageId: pageCtx.page.id,
            title: pageCtx.page.title,
            spaceKey: pageCtx.page.spaceKey,
        };
        await streamAnswer(req, reply, ctx.db, actor, settings, {
            system: prompt.system,
            messages: prompt.messages,
            model: settings.pageModel,
            sources: [source],
            audit: { action: "ai.page", resourceType: "page", resourceId: pageCtx.page.id, pageIds: [pageCtx.page.id] },
        });
    });

    app.post("/api/ai/write", async (req, reply) => {
        const actor = humanOf(req);
        const settings = await settingsForFeature(store, "write");
        const body = parseWith(writeBody, req.body);
        if (body.action !== "draft" && body.text.trim() === "") throw badRequest("Поле «text» не може бути порожнім");
        if ((body.action === "custom" || body.action === "draft") && !body.instruction?.trim()) {
            throw badRequest("Поле «instruction» є обов'язковим для цієї дії");
        }
        takeQuota(limiter, actor, settings);
        const prompt = writeMessages(body.action, body.text, body.instruction, body.pageTitle);
        // Drafts write new content and use the answer model; every other editor action uses the write model.
        const model = body.action === "draft" ? settings.answerModel : settings.writeModel;
        await streamAnswer(req, reply, ctx.db, actor, settings, {
            system: prompt.system,
            messages: prompt.messages,
            model,
            sources: null,
            audit: { action: "ai.write", resourceType: null, resourceId: null, pageIds: [] },
        });
    });

    app.post<ProposalRoute>("/api/ai/proposal/:proposalId", async (req, reply) => {
        const actor = humanOf(req);
        const settings = await settingsForFeature(store, "proposal");
        parseWith(proposalBody, req.body);
        takeQuota(limiter, actor, settings);
        const proposal = await ctx.services.getProposal(actor, req.params.proposalId);
        const prompt = proposalMessages(proposal);
        await streamAnswer(req, reply, ctx.db, actor, settings, {
            system: prompt.system,
            messages: prompt.messages,
            model: settings.proposalModel,
            sources: null,
            audit: {
                action: "ai.proposal",
                resourceType: "proposal",
                resourceId: proposal.id,
                pageIds: proposal.pageId ? [proposal.pageId] : [],
            },
        });
    });
}

/** Only human users with a session may use AI. Agents have their own model and are refused here. */
function humanOf(req: FastifyRequest): Extract<Actor, { type: "user" }> {
    const actor = actorOf(req);
    if (actor.type !== "user") throw forbidden("AI-асистент доступний лише людям; агенти користуються власною моделлю");
    return actor;
}

/** The feature must be switched on (403) and configured with a key (503). Read after the settings are loaded. */
async function settingsForFeature(store: SettingsStore, feature: AiFeature): Promise<AiSettings> {
    await store.ready;
    if (!aiFeatureOn(store, feature)) throw aiFeatureDisabled();
    const settings = aiSettings(store);
    if (!settings) throw aiDisabled();
    return settings;
}

function takeQuota(limiter: SlidingWindowLimiter, actor: Extract<Actor, { type: "user" }>, settings: AiSettings): void {
    if (!limiter.take(actor.id, settings.requestsPerHour)) {
        throw new AppError(429, "rate_limited", "Забагато запитів до AI, спробуйте пізніше");
    }
}

interface StreamPlan {
    system: string;
    messages: ChatMessage[];
    model: string;
    /** Sent as the first event when present (ask and page only). */
    sources: AiSource[] | null;
    audit: Omit<AiAudit, "model" | "inputTokens" | "outputTokens">;
}

/**
 * Calls the model and streams its answer as SSE. Failures before the upstream accepts the request keep the JSON error
 * envelope. Once the stream has started, failures are sent as an `error` event. Every call that reaches this point
 * writes one audit row, without prompt or answer text.
 */
async function streamAnswer(
    req: FastifyRequest,
    reply: FastifyReply,
    db: Db,
    actor: Extract<Actor, { type: "user" }>,
    settings: AiSettings,
    plan: StreamPlan,
): Promise<void> {
    // Defence in depth: the settings store only yields allowed models, but a call never leaves with another one.
    if (!isAllowedModel(plan.model)) throw new AppError(503, "ai_model_not_allowed", "Модель AI не дозволена в налаштуваннях");

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, settings.timeoutMs);
    // The browser closed the connection: stop the upstream call, which is billed per token.
    const onClientClose = (): void => controller.abort();
    reply.raw.once("close", onClientClose);

    const usage = { model: plan.model, inputTokens: 0, outputTokens: 0 };
    let streaming = false;
    try {
        let upstream: Response;
        try {
            upstream = await openMessageStream(
                settings,
                {
                    model: plan.model,
                    max_tokens: settings.maxOutputTokens,
                    system: withWorkspaceInstructions(plan.system, settings),
                    messages: plan.messages,
                },
                controller.signal,
            );
        } catch (err) {
            throw timedOut ? new AppError(504, "ai_timeout", "AI-сервіс не відповів вчасно") : err;
        }

        streaming = true;
        openSse(reply);
        if (plan.sources) sendEvent(reply.raw, "sources", { sources: plan.sources });
        try {
            const summary = await readMessageStream(upstream, plan.model, (text) => sendEvent(reply.raw, "delta", { text }));
            usage.model = summary.model;
            usage.inputTokens = summary.inputTokens;
            usage.outputTokens = summary.outputTokens;
            // The flag is sent only for a cut-off answer, so a complete answer's done event stays as it was.
            sendEvent(reply.raw, "done", {
                model: usage.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                ...(summary.truncated ? { truncated: true } : {}),
            });
        } catch (err) {
            sendEvent(reply.raw, "error", { message: streamErrorText(err, timedOut) });
        }
    } finally {
        clearTimeout(timer);
        reply.raw.off("close", onClientClose);
        // The audit row is written before the response ends, so a client that sees the end of the stream also sees the row.
        try {
            await writeAiAudit(db, actor, { ...plan.audit, ...usage });
        } catch (err) {
            // The answer is already decided; a failed audit write is logged without the request content.
            req.log.error({ err: err instanceof Error ? err.name : "unknown" }, "не вдалося записати аудит AI");
        }
        if (streaming && !reply.raw.writableEnded) reply.raw.end();
    }
}

/** Takes over the response for SSE. Called only after the upstream accepted the request. */
function openSse(reply: FastifyReply): void {
    reply.hijack();
    reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
    });
    reply.raw.flushHeaders();
}

function sendEvent(raw: ServerResponse, event: string, data: unknown): void {
    if (raw.writableEnded || raw.destroyed) return;
    raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function streamErrorText(err: unknown, timedOut: boolean): string {
    if (timedOut) return "AI-сервіс не відповів вчасно";
    if (err instanceof AiStreamError) return err.message;
    return "AI-сервіс перервав відповідь, спробуйте ще раз";
}

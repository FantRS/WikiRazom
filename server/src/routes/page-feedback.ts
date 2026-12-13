import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { getFeedback, removeFeedback, setFeedback } from "../page-feedback.js";
import { RELATED_DEFAULT, RELATED_MAX, relatedPages } from "../page-related.js";
import { TokenBuckets } from "../runtime/metrics.js";
import { AppError, type Actor } from "../types.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

/** Raw input is accepted up to this size and cut to FEEDBACK_NOTE_CHARS after cleaning. */
const NOTE_INPUT_CHARS = 2000;
/** Answers per person per minute: a burst of 30, refilled at 30 a minute. */
const FEEDBACK_PER_MINUTE = 30;
const FEEDBACK_MESSAGE = "Забагато відгуків, спробуйте пізніше";

const feedbackBody = z.object({
    helpful: z.boolean(),
    comment: z.string().max(NOTE_INPUT_CHARS).optional(),
});

const relatedQuery = z.object({
    limit: z.coerce.number().int().min(1).max(RELATED_MAX).optional(),
});

interface PageIdRoute {
    Params: { id: string };
}

/** Takes one answer from the actor's budget, or refuses with 429 and Retry-After. */
function takeAnswer(bucket: TokenBuckets, actor: Actor, reply: FastifyReply): void {
    const taken = bucket.take(`${actor.type}:${actor.id}`);
    if (taken.ok) return;
    reply.header("Retry-After", String(taken.retryAfterSec));
    throw new AppError(429, "rate_limited", FEEDBACK_MESSAGE);
}

/**
 * Reader feedback and related pages of a page. The rules live in page-feedback.ts and page-related.ts. Answers have a
 * budget of their own, so they never use up the budget of expensive reads.
 */
export function registerPageFeedbackRoutes(app: FastifyInstance, { db }: RouteCtx): void {
    const answers = new TokenBuckets(FEEDBACK_PER_MINUTE, FEEDBACK_PER_MINUTE);

    app.get<PageIdRoute>("/api/pages/:id/feedback", async (req) => getFeedback(db, actorOf(req), req.params.id));

    app.put<PageIdRoute>("/api/pages/:id/feedback", async (req, reply) => {
        const actor = actorOf(req);
        takeAnswer(answers, actor, reply);
        const body = parseWith(feedbackBody, req.body);
        return setFeedback(db, actor, req.params.id, { helpful: body.helpful, comment: body.comment });
    });

    app.delete<PageIdRoute>("/api/pages/:id/feedback", async (req, reply) => {
        await removeFeedback(db, actorOf(req), req.params.id);
        return reply.code(204).send();
    });

    app.get<PageIdRoute>("/api/pages/:id/related", async (req) => {
        const q = parseWith(relatedQuery, req.query);
        return relatedPages(db, actorOf(req), req.params.id, q.limit ?? RELATED_DEFAULT);
    });
}

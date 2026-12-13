import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Digest } from "../digest.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

const createWebhookBody = z.object({
    url: z.string(),
    events: z.array(z.string()),
    spaceIds: z.array(z.string()).nullable().optional(),
    active: z.boolean().optional(),
});

const updateWebhookBody = z.object({
    url: z.string().optional(),
    events: z.array(z.string()).optional(),
    spaceIds: z.array(z.string()).nullable().optional(),
    active: z.boolean().optional(),
    rotateSecret: z.boolean().optional(),
});

interface IdRoute {
    Params: { id: string };
}

/** Webhooks and the weekly digest. Every route is for workspace admins; the services and the digest check that again. */
export function registerIntegrationRoutes(app: FastifyInstance, ctx: RouteCtx, digest: Digest): void {
    app.get("/api/admin/webhooks", async (req) => ctx.services.listWebhooks(actorOf(req)));

    // The secret is in this response once, and nowhere else.
    app.post("/api/admin/webhooks", async (req, reply) => {
        const body = parseWith(createWebhookBody, req.body);
        const dto = await ctx.services.createWebhook(actorOf(req), body);
        reply.code(201);
        return dto;
    });

    app.patch<IdRoute>("/api/admin/webhooks/:id", async (req) => {
        const body = parseWith(updateWebhookBody, req.body);
        return ctx.services.updateWebhook(actorOf(req), req.params.id, body);
    });

    app.delete<IdRoute>("/api/admin/webhooks/:id", async (req, reply) => {
        await ctx.services.deleteWebhook(actorOf(req), req.params.id);
        return reply.code(204).send();
    });

    app.post<IdRoute>("/api/admin/webhooks/:id/test", async (req) => ctx.services.testWebhook(actorOf(req), req.params.id));

    app.get("/api/admin/digest/preview", async (req) => digest.preview(actorOf(req)));

    app.post("/api/admin/digest/send", async (req) => digest.send(actorOf(req)));
}

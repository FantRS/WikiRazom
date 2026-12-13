import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LEVELS } from "../types.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

const resourceType = z.enum(["space", "page"]);

const grantBody = z.object({
    resourceType,
    resourceId: z.string(),
    principalType: z.enum(["user", "agent", "group"]),
    principalId: z.string(),
    level: z.enum(LEVELS),
});

const grantListQuery = z.object({
    resourceType,
    resourceId: z.string(),
});

const effectiveQuery = z.object({
    principalType: z.enum(["user", "agent"]),
    principalId: z.string(),
    resourceType,
    resourceId: z.string(),
});

const searchQuery = z.object({
    q: z.string().optional(),
    spaceId: z.string().optional(),
    limit: z.coerce.number().int().optional(),
    /** "all" (default) or "any": any matches some words and ranks by how many. */
    mode: z.enum(["all", "any"]).optional(),
    /** meta=1 answers { hits, suggestion, total, tookMs } instead of the plain array of hits. */
    meta: z.enum(["0", "1"]).optional(),
});

interface GrantIdRoute {
    Params: { id: string };
}

export function registerAccessRoutes(app: FastifyInstance, { services }: RouteCtx): void {
    app.get("/api/grants", async (req) => {
        const q = parseWith(grantListQuery, req.query);
        return services.listGrants(actorOf(req), q.resourceType, q.resourceId);
    });

    app.post("/api/grants", async (req) => {
        // Upsert: an existing grant for the same principal is replaced, so this answers 200.
        const body = parseWith(grantBody, req.body);
        return services.setGrant(actorOf(req), body);
    });

    app.delete<GrantIdRoute>("/api/grants/:id", async (req, reply) => {
        await services.removeGrant(actorOf(req), req.params.id);
        return reply.code(204).send();
    });

    app.get("/api/grants/effective", async (req) => {
        const q = parseWith(effectiveQuery, req.query);
        return services.effectiveLevel(actorOf(req), q);
    });

    // Search syntax and filters: server/src/search/query.ts. Hits are pages the actor can read, never more than `limit`.
    app.get("/api/search", async (req) => {
        const q = parseWith(searchQuery, req.query);
        const opts = { spaceId: q.spaceId, limit: q.limit, mode: q.mode };
        if (q.meta === "1") return services.searchDetailed(actorOf(req), q.q ?? "", opts);
        return services.search(actorOf(req), q.q ?? "", opts);
    });

    app.get("/api/directory", async (req) => services.directory(actorOf(req)));
}

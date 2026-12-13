import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

const createUserBody = z.object({
    email: z.string(),
    name: z.string(),
    password: z.string(),
    isAdmin: z.boolean().optional(),
});

const updateUserBody = z.object({
    name: z.string().optional(),
    isAdmin: z.boolean().optional(),
    disabled: z.boolean().optional(),
    password: z.string().optional(),
});

const createGroupBody = z.object({
    name: z.string(),
    description: z.string().optional(),
});

const memberRef = z.object({ type: z.enum(["user", "agent"]), id: z.string() });
const setMembersBody = z.object({
    members: z.array(memberRef),
    // The membership the editor loaded. A save over a group that has changed since is refused with 409.
    expectedMembers: z.array(memberRef).optional(),
});

const createAgentBody = z.object({
    name: z.string(),
    description: z.string().optional(),
});

const updateAgentBody = z.object({
    name: z.string().optional(),
    description: z.string().optional(),
    disabled: z.boolean().optional(),
});

const createTokenBody = z.object({
    name: z.string(),
    spaceIds: z.array(z.string()).nullable().optional(),
    pageIds: z.array(z.string()).nullable().optional(),
    maxLevel: z.enum(["read", "comment", "propose", "edit"]),
    tools: z.array(z.string()).nullable().optional(),
    expiresAt: z.string().nullable().optional(),
});

const auditQuery = z.object({
    limit: z.coerce.number().int().optional(),
    before: z.coerce.number().int().optional(),
    actorType: z.string().optional(),
    actorId: z.string().optional(),
    resourceId: z.string().optional(),
});

interface IdRoute {
    Params: { id: string };
}

/** Workspace admin area. Each service method checks for a human workspace admin itself. */
export function registerAdminRoutes(app: FastifyInstance, { services }: RouteCtx): void {
    registerUserRoutes(app, services);
    registerGroupRoutes(app, services);
    registerAgentRoutes(app, services);
    registerAuditRoutes(app, services);
    registerGrantRoutes(app, services);
}

const principalGrantsQuery = z.object({
    principalType: z.enum(["user", "agent", "group"]),
    principalId: z.string().min(1).max(128),
});

/** Every grant of one principal in one request: the admin's access drawer reads it instead of every node. */
function registerGrantRoutes(app: FastifyInstance, services: RouteCtx["services"]): void {
    app.get("/api/admin/grants", async (req) => {
        const q = parseWith(principalGrantsQuery, req.query);
        return services.listPrincipalGrants(actorOf(req), q.principalType, q.principalId);
    });
}

function registerUserRoutes(app: FastifyInstance, services: RouteCtx["services"]): void {
    app.get("/api/admin/users", async (req) => services.listUsers(actorOf(req)));

    app.post("/api/admin/users", async (req, reply) => {
        const body = parseWith(createUserBody, req.body);
        const dto = await services.createUser(actorOf(req), body);
        reply.code(201);
        return dto;
    });

    app.patch<IdRoute>("/api/admin/users/:id", async (req) => {
        const body = parseWith(updateUserBody, req.body);
        return services.updateUser(actorOf(req), req.params.id, body);
    });
}

function registerGroupRoutes(app: FastifyInstance, services: RouteCtx["services"]): void {
    app.get("/api/admin/groups", async (req) => services.listGroups(actorOf(req)));

    app.post("/api/admin/groups", async (req, reply) => {
        const body = parseWith(createGroupBody, req.body);
        const dto = await services.createGroup(actorOf(req), body);
        reply.code(201);
        return dto;
    });

    app.put<IdRoute>("/api/admin/groups/:id/members", async (req) => {
        const body = parseWith(setMembersBody, req.body);
        return services.setGroupMembers(actorOf(req), req.params.id, body.members, body.expectedMembers);
    });
}

function registerAgentRoutes(app: FastifyInstance, services: RouteCtx["services"]): void {
    app.get("/api/admin/agents", async (req) => services.listAgents(actorOf(req)));

    app.post("/api/admin/agents", async (req, reply) => {
        const body = parseWith(createAgentBody, req.body);
        const dto = await services.createAgent(actorOf(req), body);
        reply.code(201);
        return dto;
    });

    app.patch<IdRoute>("/api/admin/agents/:id", async (req) => {
        const body = parseWith(updateAgentBody, req.body);
        return services.updateAgent(actorOf(req), req.params.id, body);
    });

    app.get<IdRoute>("/api/admin/agents/:id/tokens", async (req) =>
        services.listTokens(actorOf(req), req.params.id),
    );

    // The response carries the plaintext token exactly once; it is never stored or logged.
    app.post<IdRoute>("/api/admin/agents/:id/tokens", async (req, reply) => {
        const body = parseWith(createTokenBody, req.body);
        const created = await services.createToken(actorOf(req), req.params.id, body);
        reply.code(201);
        return created;
    });

    app.delete<IdRoute>("/api/admin/tokens/:id", async (req, reply) => {
        await services.revokeToken(actorOf(req), req.params.id);
        return reply.code(204).send();
    });
}

function registerAuditRoutes(app: FastifyInstance, services: RouteCtx["services"]): void {
    app.get("/api/admin/audit", async (req) => {
        const q = parseWith(auditQuery, req.query);
        return services.listAudit(actorOf(req), q);
    });
}

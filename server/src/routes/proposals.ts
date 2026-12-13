import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_PAGE, encodeCursor } from "../cursor.js";
import { actorOf, pageOfRows, parseWith, probeLimit, type RouteCtx } from "./shared.js";

// The same limits as the MCP tools propose_edit and propose_new_page (server/src/mcp.ts).
const proposalBody = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("edit"),
        pageId: z.string(),
        baseVersion: z.number().int(),
        title: z.string().max(300).optional(),
        contentMd: z.string(),
        rationale: z.string().max(2000).optional(),
    }),
    z.object({
        kind: z.literal("create"),
        spaceId: z.string(),
        parentId: z.string().nullable().optional(),
        title: z.string().max(300),
        contentMd: z.string(),
        rationale: z.string().max(2000).optional(),
    }),
]);

const listQuery = z.object({
    status: z.enum(["open", "accepted", "rejected", "withdrawn"]).optional(),
    spaceId: z.string().optional(),
    pageId: z.string().optional(),
    mine: z.enum(["0", "1"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    cursor: z.string().max(512).optional(),
});

const acceptBody = z.object({ note: z.string().optional(), force: z.boolean().optional() });
const rejectBody = z.object({ note: z.string().optional() });

interface ProposalIdRoute {
    Params: { id: string };
}

export function registerProposalRoutes(app: FastifyInstance, { services }: RouteCtx): void {
    // Summaries only (no bodies or diffs). 50 per page by default, 200 at most; the next cursor is in X-Next-Cursor.
    app.get("/api/proposals", async (req, reply) => {
        const q = parseWith(listQuery, req.query);
        const rows = await services.listProposals(actorOf(req), {
            status: q.status,
            spaceId: q.spaceId,
            pageId: q.pageId,
            mine: q.mine === "1",
            limit: probeLimit(q.limit, DEFAULT_PAGE),
            cursor: q.cursor,
        });
        return pageOfRows(reply, rows, q.limit ?? DEFAULT_PAGE, (r) => encodeCursor([Date.parse(r.createdAt), r.id]));
    });

    // Same filters and visibility as the list; the number only, for the sidebar and the home page.
    app.get("/api/proposals/count", async (req) => {
        const q = parseWith(listQuery, req.query);
        const count = await services.countProposals(actorOf(req), {
            status: q.status,
            spaceId: q.spaceId,
            pageId: q.pageId,
            mine: q.mine === "1",
        });
        return { count };
    });

    app.post("/api/proposals", async (req, reply) => {
        const body = parseWith(proposalBody, req.body);
        const dto = await services.createProposal(actorOf(req), body);
        reply.code(201);
        return dto;
    });

    app.get<ProposalIdRoute>("/api/proposals/:id", async (req) => services.getProposal(actorOf(req), req.params.id));

    app.post<ProposalIdRoute>("/api/proposals/:id/accept", async (req) => {
        const body = parseWith(acceptBody, req.body);
        return services.acceptProposal(actorOf(req), req.params.id, body);
    });

    app.post<ProposalIdRoute>("/api/proposals/:id/reject", async (req) => {
        const body = parseWith(rejectBody, req.body);
        return services.rejectProposal(actorOf(req), req.params.id, body);
    });

    app.post<ProposalIdRoute>("/api/proposals/:id/withdraw", async (req) =>
        services.withdrawProposal(actorOf(req), req.params.id),
    );
}

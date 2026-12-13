import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { spaceLevel, toolAllowed } from "../permissions.js";
import { EDIT_TOOLS, STUDIO_PREFIX, type StudioBridge } from "../studio.js";
import { AppError, atLeast, forbidden, type Level } from "../types.js";
import { actorOf, parseWith, type RouteCtx } from "./shared.js";

export interface DiagramDto {
    id: string;
    spaceId: string;
    name: string;
    desc: string;
    nodeCount: number;
    updatedAt: string | null;
    url: string;
    level: Level;
}

/** U+0000–U+001F and U+007F–U+009F: a diagram name is one line of text, so no control characters (NUL, ESC, newline, tab) */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const createBody = z.object({
    name: z
        .string()
        .trim()
        .min(1, "Потрібна назва схеми")
        .max(120)
        .refine((s) => !CONTROL.test(s), "Назва схеми не може містити керівних символів"),
    desc: z.string().max(2000).optional(),
    text: z.string().max(200_000).optional(),
});

/** Diagrams ("Студія схем") of a space. Access to a diagram = the actor's level on its space. */
export function registerDiagramRoutes(app: FastifyInstance, ctx: RouteCtx, studio: StudioBridge | undefined): void {
    const requireStudio = (): StudioBridge => {
        if (!studio) throw new AppError(503, "unavailable", "Студія схем вимкнена на цьому сервері");
        return studio;
    };

    // Reads are not gated by a token's tools allowlist. The allowlist names MCP tools and studio write tools, so a read
    // follows the token's level and space scope, as the page reads do (see README, "Підключення агента").
    app.get<{ Params: { id: string } }>("/api/spaces/:id/diagrams", async (req) => {
        const actor = actorOf(req);
        const bridge = requireStudio();
        const space = await ctx.services.getSpace(actor, req.params.id); // 404 when the space is not visible
        const level = await spaceLevel(ctx.db, actor, space.id);
        if (!atLeast(level, "read")) return [];
        const rows = await ctx.db.query<{ project_id: string }>("SELECT project_id FROM studio_projects WHERE space_id = $1 ORDER BY created_at", [space.id]);
        const out: DiagramDto[] = [];
        for (const r of rows) {
            const info = bridge.projectInfo(r.project_id);
            if (!info || info.deleted) continue;
            out.push({
                id: r.project_id,
                spaceId: space.id,
                name: info.name,
                desc: info.desc,
                nodeCount: info.nodeCount,
                updatedAt: info.updatedAt ? new Date(info.updatedAt).toISOString() : null,
                url: `${STUDIO_PREFIX}/#p-${r.project_id}`,
                level,
            });
        }
        return out;
    });

    app.post<{ Params: { id: string } }>("/api/spaces/:id/diagrams", async (req, reply) => {
        const actor = actorOf(req);
        const bridge = requireStudio();
        const body = parseWith(createBody, req.body);
        const space = await ctx.services.getSpace(actor, req.params.id);
        const level = await spaceLevel(ctx.db, actor, space.id);
        if (!atLeast(level, "edit")) throw forbidden("Створювати схеми можна з правом редагування простору");
        // A new diagram is a diagram write: a token with an allowlist must name a studio write tool, as studio REST writes
        // do (studio.ts toolsAllowWrite). Checked before the studio is called, so a refused create leaves no project behind.
        if (!EDIT_TOOLS.some((tool) => toolAllowed(actor, tool))) throw forbidden("Токен не дозволяє змінювати схеми");
        const { id } = await bridge.createProject(space.id, body, actor.type === "user" ? actor.id : null);
        await ctx.db.query(
            `INSERT INTO audit_log (actor_type, actor_id, token_id, action, resource_type, resource_id, detail)
             VALUES ($1, $2, $3, 'diagram.create', 'diagram', $4, $5)`,
            [actor.type, actor.id, actor.type === "agent" ? (actor.token?.id ?? null) : null, id, JSON.stringify({ spaceId: space.id, name: body.name })],
        );
        const info = bridge.projectInfo(id);
        const dto: DiagramDto = {
            id,
            spaceId: space.id,
            name: info?.name ?? body.name,
            desc: info?.desc ?? "",
            nodeCount: info?.nodeCount ?? 0,
            updatedAt: info?.updatedAt ? new Date(info.updatedAt).toISOString() : null,
            url: `${STUDIO_PREFIX}/#p-${id}`,
            level,
        };
        return reply.code(201).send(dto);
    });
}

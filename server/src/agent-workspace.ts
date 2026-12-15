import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { newId, type Db } from "./db.js";
import { type Actor, conflict, forbidden, notFound } from "./types.js";
import { actorOf, type RouteCtx, parseWith } from "./routes/shared.js";
import { linkedPages } from "./page-links.js";

type Agent = Extract<Actor,{type:"agent"}>;
export const keySchema = z.string().trim().regex(/^[a-zA-Z0-9_-]{1,32}$/);
const admin = (a: Actor) => {
    if (a.type !== "user" || !a.isAdmin) throw forbidden();
    return a;
};

async function log(t: Db,a: Actor,action: string,type: string,id: string,data: object) {
    await t.query("INSERT INTO audit_log(actor_type,actor_id,token_id,action,resource_type,resource_id,detail) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [a.type,a.id,a.type==="agent"?a.token?.id:null,action,type,id,JSON.stringify(data)]);
}

export async function createAgentSpace(db: Db,a: Agent,key: string,name: string) {
    const token = a.token;
    if (!token || token.maxLevel !== "edit" || token.spaceIds || token.pageIds || !token.tools?.includes("create_space"))
        throw forbidden("Потрібен окремий дозвіл create_space у списку інструментів токена edit без прив’язки до наявних просторів або сторінок.");
    return db.tx(async t => {
        const id = newId();
        const row = await t.one("INSERT INTO spaces(id,key,name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",[id,key,name]);
        if (!row) throw conflict("Цей ключ недоступний");
        await t.query("INSERT INTO grants(id,resource_type,resource_id,principal_type,principal_id,level) VALUES ($1,'space',$2,'agent',$3,'edit')",[newId(),id,a.id]);
        await log(t,a,"space.create","space",id,{name,key,level:"edit"});
        return {id,key,name,level:"edit"};
    });
}

export async function requestSpace(db: Db,a: Agent,key: string,level: string,reason: string) {
    return db.tx(async t => {
        const row = await t.one(`INSERT INTO agent_requests(id,agent_id,space_key,requested,reason)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id,status`,[newId(),a.id,key,level,reason]);
        if (!row) return t.one("SELECT id,status FROM agent_requests WHERE agent_id=$1 AND lower(space_key)=lower($2) AND status='pending'",[a.id,key]);
        await log(t,a,"access.request","request",row.id,{key,level});
        return row;
    });
}

export function registerWorkspace(app: FastifyInstance,{db}: RouteCtx) {
    app.get<{Params:{id:string}}>("/api/pages/:id/links",req=>linkedPages(db,actorOf(req),req.params.id));
    app.get("/api/admin/agent-requests",async req=>{
        admin(actorOf(req));
        return db.query(`SELECT r.id,r.reason,r.requested,r.space_key AS key,a.name AS agent,s.name AS space,s.id AS "spaceId"
            FROM agent_requests r JOIN agents a ON a.id=r.agent_id
            LEFT JOIN spaces s ON lower(s.key)=lower(r.space_key) AND s.archived_at IS NULL
            WHERE r.status='pending' AND NOT a.disabled ORDER BY r.created_at LIMIT 100`);
    });
    app.post<{Params:{id:string}}>("/api/admin/agent-requests/:id",async req=>{
        const user = admin(actorOf(req));
        const {spaceId} = parseWith(z.object({spaceId:z.string().min(1).nullable()}),req.body);
        return db.tx(async t=>{
            const row = await t.one("SELECT * FROM agent_requests WHERE id=$1 AND status='pending' FOR UPDATE",[req.params.id]);
            if (!row) throw notFound();
            if (spaceId) {
                const target = await t.one("SELECT id FROM spaces WHERE id=$1 AND lower(key)=lower($2) AND archived_at IS NULL FOR NO KEY UPDATE",[spaceId,row.space_key]);
                if (!target) throw notFound();
                await t.query(`INSERT INTO grants(id,resource_type,resource_id,principal_type,principal_id,level)
                    VALUES($1,'space',$2,'agent',$3,$4)
                    ON CONFLICT(resource_type,resource_id,principal_type,principal_id) DO UPDATE SET level=excluded.level
                    WHERE array_position(ARRAY['none','read','comment','propose','edit','admin'],grants.level)
                         < array_position(ARRAY['none','read','comment','propose','edit','admin'],excluded.level)`,[newId(),spaceId,row.agent_id,row.requested]);
            }
            const status = spaceId ? "approved" : "rejected";
            await t.query("UPDATE agent_requests SET status=$2,decided_by=$3,decided_at=now() WHERE id=$1",[row.id,status,user.id]);
            await log(t,user,"access."+status,"request",row.id,{spaceId,agentId:row.agent_id,level:row.requested});
            return {status};
        });
    });
}

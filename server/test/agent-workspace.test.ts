import { allowDirectAgentWrites } from "./helpers/agent-policy.js";
import { type FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth.js";
import { MCP_TOOLS, type Services, type SpaceDto } from "../src/contract.js";
import { type Db, newId, openDb } from "../src/db.js";
import { buildApp } from "../src/http.js";
import { createSession } from "../src/auth.js";
import { createStudio,type StudioBridge } from "../src/studio.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let studio: StudioBridge;
const dir=mkdtempSync(join(tmpdir(),"wiki-agents-"));

import { backfillLinks } from "../src/page-links.js";
import { createServices } from "../src/services.js";
import type { Actor, Level } from "../src/types.js";

let db: Db;
let svc: Services;
let admin: Actor;
let app: FastifyInstance;
let baseUrl: string;
const clients: Client[] = [];
let seq = 0;

/** Unique, alphanumeric suffix so keys, names and emails never collide. */
const uid = (prefix: string): string => `${prefix}${++seq}${Date.now().toString(36)}`;

beforeAll(async () => {
    const postgresUrl=process.env.WIKI_AGENT_TEST_URL;
    if(postgresUrl && !/^postgresql:\/\/wikirazom@127[.]0[.]0[.]1:55419\/agent_test_[0-9]+$/.test(postgresUrl)) throw Error("Окрема база тесту");
    db = await openDb(postgresUrl?{url:postgresUrl}:{pgliteDir:"memory"});
    svc = createServices(db);
    await allowDirectAgentWrites(db);
    const id = newId();
    await db.query(
        "INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)",
        [id, "admin-mcp@test.local", "Адмін", await hashPassword("admin-pass-123")],
    );
    admin = { type: "user", id, name: "Адмін", email: "admin-mcp@test.local", isAdmin: true };

    studio=await createStudio({db,postgresUrl,dataDir:dir});
    app=await buildApp({db,studio,services:svc,logger:false});
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
}, 60_000);

afterAll(async () => {
    for (const c of clients) await c.close().catch(() => undefined);
    await app.close();
    await studio.close();
    await db.close();
    rmSync(dir,{recursive:true,force:true});
});

// ---- fixtures ----------------------------------------------------------------

async function space(): Promise<SpaceDto> {
    return svc.createSpace(admin, { key: uid("MC"), name: uid("Простір") });
}

async function page(spaceId: string, title: string, contentMd = "") {
    return svc.createPage(admin, { spaceId, parentId: null, title, contentMd });
}

interface AgentToken {
    agentId: string;
    token: string;
}

async function makeAgent(opts: { maxLevel?: Level; spaceIds?: string[] | null; pageIds?: string[] | null; tools?: string[] | null } = {}): Promise<AgentToken> {
    const ag = await svc.createAgent(admin, { name: uid("agent") });
    const { token } = await svc.createToken(admin, ag.id, {
        name: "main",
        maxLevel: opts.maxLevel ?? "edit",
        spaceIds: opts.spaceIds ?? null,
        pageIds: opts.pageIds ?? null,
        tools: opts.tools ?? null,
    });
    return { agentId: ag.id, token };
}

function grantAgent(resourceType: "space" | "page", resourceId: string, agentId: string, level: Level) {
    return svc.setGrant(admin, { resourceType, resourceId, principalType: "agent", principalId: agentId, level });
}

async function connect(token: string, path = "/mcp"): Promise<Client> {
    const client = new Client({ name: "mcp-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(path, baseUrl), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    clients.push(client);
    return client;
}

const textOf = (result: unknown): string =>
    (((result as { content?: { text?: string }[] }).content) ?? []).map((c) => c.text ?? "").join("\n");

async function call(client:Client,name:string,args:Record<string,unknown>,error=false){
    const result=await client.callTool({name,arguments:args});
    if (!!result.isError!==error) throw Error(name+" "+textOf(result).slice(0,150));
    return error?null:JSON.parse(textOf(result));
}

describe("Робочий простір агентів",()=>{
    it("об’єднує одночасні незалежні правки, відхиляє перетин, відновлює текст новою ревізією",async()=>{
        const s=await space();
        const a=await makeAgent(), b=await makeAgent();
        for(const u of [a,b]) await grantAgent("space",s.id,u.agentId,"edit");
        const first=await connect(a.token), second=await connect(b.token);
        const doc=await page(s.id,"Спільний процес","Вступ\n\nСередина\n\nКінець");
        const common={pageId:doc.id,baseVersion:1,message:"Паралельна правка"};
        await Promise.all([call(first,"merge_page",{...common,contentMd:doc.contentMd.replace("Вступ","Початок")}),
            call(second,"merge_page",{...common,contentMd:doc.contentMd.replace("Кінець","Результат")})]);
        const merged=await svc.getPage(admin,doc.id);
        expect(merged.version).toBe(3);
        expect(merged.contentMd).toContain("Початок");
        expect(merged.contentMd).toContain("Результат");
        await call(first,"merge_page",{...common,contentMd:doc.contentMd.replace("Кінець","Інше")},true);
        await call(second,"restore_page",{...common,version:1},true);
        expect((await call(first,"read_revision",{pageId:doc.id,version:3})).contentMd).toEqual(merged.contentMd);
        expect((await call(second,"restore_page",{...common,baseVersion:3,version:1})).version).toBe(4);
        expect((await svc.getPage(admin,doc.id)).contentMd).toEqual(doc.contentMd);
    });
    it("розділяє запити й права та фільтрує зв’язки",async()=>{
        const s=await space(), user=await makeAgent();
        const client=await connect(user.token);
        const req={key:s.key,level:"edit",reason:"Для інструкцій"};
        const request=await call(client,"request_space_access",req);
        expect((await call(client,"request_space_access",req)).id).toBe(request.id);
        const target=await page(s.id,"Інструкція");
        await call(client,"get_links",{pageId:target.id},true);
        const headers={cookie:"wrz_session="+await createSession(db,admin.id),origin:baseUrl};
        const res=await fetch(baseUrl+"/api/admin/agent-requests/"+request.id,{method:"POST",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({spaceId:s.id})});
        expect(res.status).toBe(200);
        expect((await call(client,"my_access_requests",{}))[0].status).toBe("approved");
        const src=await page(s.id,"Джерело","[Інструкція](/p/"+target.id+")");
        // Імітація старих даних лише всередині тимчасової тестової бази.
        await db.query("DELETE FROM page_links WHERE source_id=$1",[src.id]);
        await db.query("DELETE FROM wiki_backfills WHERE name='links-v1'");
        await backfillLinks(db);
        await backfillLinks(db);
        expect(await call(client,"get_links",{pageId:target.id})).toMatchObject([{id:src.id,direction:"incoming"}]);
        const hidden=await page(s.id,"Внутрішня стаття","[Інструкція](/p/"+target.id+")");
        await grantAgent("page",hidden.id,user.agentId,"none");
        expect(await call(client,"get_links",{pageId:target.id})).toMatchObject([{id:src.id,direction:"incoming"}]);
        expect(await call(client,"get_links",{pageId:src.id})).toMatchObject([{id:target.id,direction:"outgoing"}]);
        await svc.updatePage(admin,src.id,{baseVersion:1,contentMd:"Оновлено"});
        expect(await call(client,"get_links",{pageId:target.id})).toEqual([]);
    });
    it("створює простір лише з окремим дозволом, записує схему й зображення",async()=>{
        const key=uid("doc");
        const ordinary=await makeAgent();
        await call(await connect(ordinary.token),"create_space",{key,name:"Тест"},true);
        const user=await makeAgent({tools:[...MCP_TOOLS.map(t=>t.name),"studio.read_diagram","studio.edit_diagram"]});
        const client=await connect(user.token);
        const s=await call(client,"create_space",{key,name:"Документація"});
        const doc=await page(s.id,"Старт");
        const created=await call(client,"create_studio_diagram",{spaceId:s.id,name:"Процес",text:'node a process "Розпочати"'});
        expect(await call(client,"list_studio_diagrams",{spaceId:s.id})).toMatchObject([{id:created.id,nodeCount:1}]);
        const diagrams=await connect(user.token,"/studio/mcp");
        const read=await diagrams.callTool({name:"read_diagram",arguments:{project:created.id,format:"json"}});
        expect(read.isError).toBeFalsy();
        const rev=(read.structuredContent as {rev:number})?.rev;
        expect(typeof rev).toBe("number");
        const change={name:"edit_diagram",arguments:{project:created.id,expected_rev:rev,actions:[{do:"add_step",text:"Фініш"}]}};
        expect((await diagrams.callTool(change)).isError).toBeFalsy();
        expect((await diagrams.callTool(change)).isError).toBe(true);
        const image=await call(client,"upload_image",{pageId:doc.id,fileName:"test.png",mimeType:"image/png",base64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="});
        expect(image.markdown).toContain("/api/attachments/");
    });
});

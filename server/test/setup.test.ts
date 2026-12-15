import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createServices } from "../src/services.js";
import { pendingIndexCount } from "../src/search/indexer.js";
import { buildApp } from "../src/http.js";
import { verifyPassword } from "../src/auth.js";
import { type Db, openDb } from "../src/db.js";
import { settingsFor } from "../src/settings/store.js";
import { initializeTeam } from "../src/setup.js";

describe("clean team setup", () => {
    let db: Db;
    beforeEach(async () => { db = await openDb({ pgliteDir: "memory" }); }, 60000);
    afterEach(async () => { await db.close(); });

    const input = { email: "Owner@Example.com", name: " Олена ", password: randomUUID() };

    it("creates the first admin, one private space and an editable practical guide", async () => {
        const result = await initializeTeam(db, input);
        expect(result.email).toBe("owner@example.com");
        const users = await db.query<any>("SELECT email,name,is_admin,password_hash FROM users");
        expect(users).toHaveLength(1);
        expect(users[0]).toMatchObject({ email: "owner@example.com", name: "Олена", is_admin: true });
        expect(await verifyPassword(input.password, users[0].password_hash)).toBe(true);
        expect(users[0].password_hash).not.toContain(input.password);
        expect(await db.query("SELECT * FROM spaces")).toHaveLength(1);
        expect(await db.query("SELECT * FROM pages")).toHaveLength(1);
        const page = await db.one<any>("SELECT title,content_md,status,owner_id FROM pages");
        expect(page.title).toMatch(/першу інструкцію/i);
        expect(page.content_md).toContain("## 1. Оберіть процес");
        expect(page.content_md).toContain("## 4. Призначте власника");
        expect(page.status).toBe("published");
        expect(await db.query("SELECT * FROM revisions")).toHaveLength(1);
    });

    it("allows one local setup and pins a searchable guide", async () => {
        const app = await buildApp({ db, localSetup: true });
        const url = "/api/auth/setup";
        const headers = { host: "127.0.0.1:3426", origin: "http://127.0.0.1:3426" };
        const local = { remoteAddress: "127.0.0.1", url, headers };
        try {
            expect((await app.inject(local)).json()).toEqual({ available: true });
            const created = await app.inject({ ...local, method: "POST", payload: input });
            expect(created.statusCode).toBe(200);
            expect((await app.inject(local)).json()).toEqual({ available: false });
            expect((await app.inject({ ...local, method: "POST", payload: input })).statusCode).toBe(403);
            const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: input.email, password: input.password } });
            const cookie = login.cookies.map(c => c.name + "=" + c.value).join("; ");
            const space = (await app.inject({ url: "/api/spaces/team", headers: { cookie } })).json();
            const result = (await app.inject({ url: "/api/search?q=" + encodeURIComponent("інструкцію"), headers: { cookie } })).json();
            expect(space.pinnedPageIds).toHaveLength(1);
            expect(result[0].title).toBe("Створіть першу інструкцію");
        } finally { await app.close(); }
    }, 60000);

    it("зберігає вибір власника при першому запуску та відхиляє зайві параметри", async () => {
        const app = await buildApp({ db, localSetup: true });
        try {
            const local = {method:"POST" as const, url:"/api/auth/setup",remoteAddress:"127.0.0.1",headers:{host:"127.0.0.1:3426",origin:"http://127.0.0.1:3426"}};
            const options = {workspaceName:"Тест",spaceName:"Люди",language:"en",colorScheme:"dark",density:"compact",attachmentsEnabled:false,commentsEnabled:false};
            expect((await app.inject({...local,payload:{...input,options:{...options,extra:true}}})).statusCode).toBe(400);
            const res=await app.inject({...local,payload:{...input,options}});
            expect(res.statusCode).toBe(200);
            expect(res.json().spaceName).toBe("Люди");
            const user=await db.one("SELECT id FROM users LIMIT 1");
            const page=await db.one("SELECT id FROM pages LIMIT 1");
            const owner={type:"user" as const,id:user!.id,isAdmin:true,email:input.email,name:input.name};
            const services=createServices(db);
            await expect(services.addComment(owner,page!.id,"Тест")).rejects.toThrow(/вимкнено/);
            await expect(services.uploadAttachment(owner,page!.id,{fileName:"a.txt",data:Buffer.from("a"),mimeType:"text/plain"})).rejects.toThrow(/вимкнено/);
            const login=await app.inject({method:"POST",url:"/api/auth/login",payload:{email:input.email,password:input.password}});
            const headers={cookie:login.cookies.map(c=>c.name+"="+c.value).join("; ")};
            const url="/api/pages/"+page!.id+"/export";
            expect((await app.inject({url,headers})).statusCode).toBe(200);
            await settingsFor(db).update(owner,{"content.exportEnabled":false});
            expect((await app.inject({url,headers})).statusCode).toBe(403);
            const space=await db.one("SELECT id FROM spaces LIMIT 1");
            expect((await app.inject({url:"/api/spaces/"+space!.id+"/export",headers})).statusCode).toBe(403);
            const rows=Object.fromEntries((await db.query("SELECT key,value FROM settings")).map(r=>[r.key,r.value]));
            expect(rows).toMatchObject({"general.workspaceName":"Тест","general.language":"en","appearance.density":"compact","content.attachmentsEnabled":false});
        } finally {await app.close();}
    },60000);

    it("keeps browser setup off by default", async () => {
        const app = await buildApp({ db });
        try {
            expect((await app.inject({ url: "/api/auth/setup" })).json()).toEqual({ available: false });
        } finally { await app.close(); }
    });

    it("refuses a repeat without changing the first account", async () => {
        await initializeTeam(db, input);
        await expect(initializeTeam(db, { ...input, email: "second@example.com" })).rejects.toThrow(/лише для порожньої бази/);
        expect(await db.query("SELECT * FROM users")).toHaveLength(1);
        expect(await db.query("SELECT * FROM spaces")).toHaveLength(1);
    });

    it("leaves an empty database on invalid passwords", async () => {
        await expect(initializeTeam(db, { ...input, password: "short" })).rejects.toThrow(/щонайменше 16/);
        expect(await db.query("SELECT * FROM users")).toHaveLength(0);
        expect(await db.query("SELECT * FROM spaces")).toHaveLength(0);
    });

    it("проводить правку колеги від пропозиції до публікації з історією", async () => {
        await initializeTeam(db, input);
        const svc = createServices(db);
        const owner = await db.one<{ id: string; email: string; name: string }>("SELECT id,email,name FROM users WHERE is_admin");
        const admin = { ...owner!, type: "user" as const, isAdmin: true };
        const space = await svc.getSpace(admin, "team");
        const pageId = space.pinnedPageIds![0];
        const person = await svc.createUser(admin, { name: "Олег", email: "oleg@example.org", password: randomUUID() });
        const user = { type: "user" as const, id: person.id, name: person.name, email: person.email, isAdmin: false };
        expect(await svc.listSpaces(user)).toHaveLength(0);
        await svc.setGrant(admin, { resourceType: "space", resourceId: space.id, principalType: "user", principalId: user.id, level: "propose" });
        const page = await svc.getPage(user, pageId);
        await svc.addComment(user, pageId, "Хто відповідає за оновлення?");
        const proposal = await svc.createProposal(user, { kind: "edit", pageId, baseVersion: page.version,
            contentMd: page.contentMd + "\n\nВласник інструкції — керівник зміни." });
        expect((await svc.getPage(admin, pageId)).version).toBe(1);
        await svc.acceptProposal(admin, proposal.id);
        expect((await svc.getPage(user, pageId)).contentMd).toContain("керівник зміни");
        expect((await svc.listRevisions(admin, pageId)).map(r => r.version)).toEqual([2, 1]);
        expect((await svc.exportSpace(admin, space.id))[0].contentMd).toContain("керівник зміни");
    }, 60000);

    it("закриває відкладену індексацію разом із базою", async () => {
        const other = await openDb({ pgliteDir: "memory" });
        const { scheduleIndex } = await import("../src/search/indexer.js");
        scheduleIndex(other, "temporary");
        expect(pendingIndexCount(other)).toBe(1);
        await other.close();
        expect(pendingIndexCount(other)).toBe(0);
    }, 60000);

    it("does not grant general access or create demo agents", async () => {
        await initializeTeam(db, input);
        expect(await db.query("SELECT * FROM grants")).toHaveLength(0);
        expect(await db.query("SELECT * FROM agents")).toHaveLength(0);
        expect(await db.query("SELECT * FROM spaces WHERE key='team'")).toHaveLength(1);
    });
});

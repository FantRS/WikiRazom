"use strict";
/* Синхронізація й цілісність даних на сервері (регресії пошуку багів) */
const test = require("node:test");
const assert = require("node:assert/strict");
const {startApp, makeClient, setupAdmin, openStream} = require("./helpers");
const node = (text, extra) => ({type: "process", text, x: 0, y: 0, w: 220, h: 84, ...extra});

async function env() {
  const t = await startApp();
  const a = await setupAdmin(t);
  await a.put("/api/db/projects/p1", {name: "P", sheetsM: {s1: {name: "Аркуш", ord: 0}}});
  for (const id of ["a", "b", "c"]) await a.put(`/api/db/projects/p1/nodes/${id}`, node(id));
  await a.put("/api/db/projects/p1/edges/e1", {from: "a", to: "b"});
  return {t, a};
}

test("update відсутнього документа: 404 у пакеті й PATCH, а з skipMissing — тихий пропуск без «привида»", async () => {
  const {t, a} = await env();
  try {
    await a.del("/api/db/projects/p1/nodes/c");
    const r1 = await a.post("/api/batch", {ops: [{op: "update", path: "projects/p1/nodes/c", data: {status: "agreed"}}]});
    assert.equal(r1.status, 404);
    const r2 = await a.post("/api/batch", {skipMissing: true, ops: [{op: "update", path: "projects/p1/nodes/c", data: {status: "agreed"}}, {op: "update", path: "projects/p1/nodes/a", data: {status: "done"}}]});
    assert.equal(r2.status, 200, r2.text);
    assert.equal(t.app.store.get("projects/p1/nodes", "c"), undefined, "привида не створено");
    assert.equal(t.app.store.get("projects/p1/nodes", "a").status, "done", "решта пакета застосована");
  } finally { await t.stop(); }
});

test("видалення блока прибирає стрілки до нього; стрілка до відсутнього блока відхиляється", async () => {
  const {t, a} = await env();
  try {
    await a.del("/api/db/projects/p1/nodes/a");
    assert.equal(t.app.store.get("projects/p1/edges", "e1"), undefined, "стрілку до видаленого блока прибрано");
    const r = await a.put("/api/db/projects/p1/edges/e2", {from: "a", to: "b"});
    assert.equal(r.status, 409); assert.equal(r.json.code, "missing_endpoint");
    const ok = await a.post("/api/batch", {ops: [{op: "set", path: "projects/p1/nodes/n9", data: node("новий")}, {op: "set", path: "projects/p1/edges/e3", data: {from: "n9", to: "b"}}]});
    assert.equal(ok.status, 200, "стрілка до блока, створеного в тому ж пакеті, приймається");
    const skip = await a.post("/api/batch", {skipMissing: true, ops: [{op: "set", path: "projects/p1/edges/e4", data: {from: "zzz", to: "b"}}, {op: "update", path: "projects/p1/nodes/b", data: {text: "B2"}}]});
    assert.equal(skip.status, 200); assert.equal(t.app.store.get("projects/p1/edges", "e4"), undefined); assert.equal(t.app.store.get("projects/p1/nodes", "b").text, "B2");
  } finally { await t.stop(); }
});

test("запис у видалений проєкт відхиляється (без «сирітських» даних)", async () => {
  const {t, a} = await env();
  try {
    await a.del("/api/db/projects/p1");
    const r = await a.put("/api/db/projects/p1/nodes/x", node("сирота"));
    assert.equal(r.status, 404);
    assert.equal(t.app.store.count("projects/p1/nodes"), 0);
    // а створення проєкту разом із блоками одним пакетом працює
    const ok = await a.post("/api/batch", {ops: [{op: "set", path: "projects/p2", data: {name: "Новий"}}, {op: "set", path: "projects/p2/nodes/n1", data: node("n1")}]});
    assert.equal(ok.status, 200, ok.text);
  } finally { await t.stop(); }
});

test("видалення аркуша прибирає його блоки, а блок, що прийшов туди пізніше, потрапляє на основний аркуш", async () => {
  const {t, a} = await env();
  try {
    await a.put("/api/db/projects/p1/nodes/s1a", node("на аркуші", {sheet: "s1"}));
    await a.patch("/api/db/projects/p1", {sheetsM: {s1: {__delete__: true}}});
    assert.equal(t.app.store.get("projects/p1/nodes", "s1a"), undefined, "блоки видаленого аркуша прибрано");
    await a.put("/api/db/projects/p1/nodes/late", node("запізнився", {sheet: "s1"}));
    const late = t.app.store.get("projects/p1/nodes", "late");
    assert.ok(late && !late.sheet, "запізнілий блок на основному аркуші");
  } finally { await t.stop(); }
});

test("вкладка іншого облікового запису не пише від чужого імені; вихід закриває відкриті потоки", async () => {
  const {t, a} = await env();
  try {
    const me = (await a.get("/api/auth/me")).json.user;
    const bad = await a.call("PATCH", "/api/db/projects/p1/nodes/a", {text: "x"}, {headers: {"x-studio-user": "u_someone_else"}});
    assert.equal(bad.status, 409); assert.equal(bad.json.code, "user_changed");
    const good = await a.call("PATCH", "/api/db/projects/p1/nodes/a", {text: "y"}, {headers: {"x-studio-user": me.id}});
    assert.equal(good.status, 200);
    const cookie = Object.entries(a.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const s = await openStream(t.base, cookie);
    await a.post("/api/auth/logout", {});
    const bye = await s.waitFor(e => e.event === "bye", 3000);
    assert.equal(bye.data.reason, "auth");
    s.close();
  } finally { await t.stop(); }
});

test("зміна ролі надсилає подію access відкритому потоку", async () => {
  const {t, a} = await env();
  try {
    await a.post("/api/admin/users", {login: "ed", name: "Ред", password: "Editor-Pass-1", role: "editor"});
    const u = (await a.get("/api/admin/users")).json.users.find(x => x.login === "ed");
    const ed = makeClient(t.base); await ed.post("/api/auth/login", {login: "ed", password: "Editor-Pass-1"});
    const s = await openStream(t.base, Object.entries(ed.jar).map(([k, v]) => `${k}=${v}`).join("; "));
    await a.patch(`/api/admin/users/${u.id}`, {role: "viewer"});
    const ev = await s.waitFor(e => e.event === "access", 3000);
    assert.equal(ev.data.role, "viewer");
    s.close();
  } finally { await t.stop(); }
});

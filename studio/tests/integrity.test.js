"use strict";
/* Цілісність і швидкодія сервера: атомарний імпорт, перезапис пакета, відкат зі «стрілками в нікуди», відкладені мітки проєкту,
   SSE, стиснення, read_diagram/validate, довгі опитування, кеш, квоти, потокові копії, файли стану */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const zlib = require("zlib");
const {startApp, makeClient, setupAdmin, openStream} = require("./helpers");
const {createApp} = require("../app");
const D = require("../lib/diagram");

const N = (x, y, extra = {}) => ({type: "process", text: "Крок", x, y, w: 200, h: 80, ...extra});
const cookieOf = api => Object.entries(api.jar).map(([k, v]) => `${k}=${v}`).join("; ");
const raw = (base, p, headers = {}) => new Promise((res, rej) => http.get(base + p, {headers}, r => { const ch = []; r.on("data", d => ch.push(d)); r.on("end", () => res({status: r.statusCode, headers: r.headers, body: Buffer.concat(ch)})); }).on("error", rej));

test("імпорт із заміною атомарний: одна погана стрілка — нічого не змінено; заміну можна відкотити", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    let r = await admin.post("/api/projects/A/import", {nodes: {old1: N(0, 0, {text: "OLD"})}, edges: {}});
    assert.equal(r.status, 200);
    const nodes = {}; for (let i = 0; i < 1200; i++) nodes["k" + i] = N(i * 10, 0);
    r = await admin.post("/api/projects/A/import", {nodes, edges: {e1: {from: "k1", to: "missing"}}});
    assert.equal(r.status, 409);
    assert.ok(t.app.store.get("projects/A/nodes", "old1"), "старий блок на місці");
    assert.equal(t.app.store.count("projects/A/nodes"), 1, "жодного нового блока");
    r = await admin.post("/api/projects/A/import", {nodes: {a: N(0, 0), b: N(0, 200)}, edges: {e: {from: "a", to: "b"}}});
    assert.equal(r.status, 200); assert.ok(r.json.changeset, "заміна — пакетом змін");
    assert.deepEqual(t.app.store.list("projects/A/nodes").map(d => d.id), ["a", "b"]);
    r = await admin.post(`/api/projects/A/changesets/${r.json.changeset}/revert`, {});
    assert.equal(r.status, 200);
    assert.deepEqual(t.app.store.list("projects/A/nodes").map(d => d.id), ["old1"]);
    assert.equal(t.app.store.count("projects/A/edges"), 0);
    // некоректний елемент масиву — 400, а не 500
    r = await admin.post("/api/projects/A/import", {nodes: [null]});
    assert.equal(r.status, 400);
  } finally { await t.stop(); }
});

test("імпорт пакета з перезаписом: проєкт стає рівно таким, як у пакеті; стрілки в нікуди відкидаються; мітки оновлено", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    const bundle = nodes => ({kind: "studio-export", version: 2, projects: {pimp: {project: {name: "Імпорт", updatedAt: 1}, nodes, edges: {e1: {from: "a", to: "b"}, ghost: {from: "a", to: "nope"}}, logring: {ring: {e: {x: {t: 1}}}}}}});
    let r = await admin.post("/api/admin/import?mode=overwrite", bundle({a: N(0, 0, {text: "A"}), b: N(0, 200, {text: "B"}), c: N(300, 0, {text: "C"})}));
    assert.equal(r.status, 200); assert.equal(r.json.droppedEdges, 1); assert.equal(r.json.replaced, 0);
    assert.deepEqual(t.app.store.list("projects/pimp/edges").map(d => d.id), ["e1"]);
    await admin.put("/api/db/projects/pimp/comments/c1", {text: "старий коментар", node: "c"});
    r = await admin.post("/api/admin/import?mode=overwrite", bundle({a: N(0, 0, {text: "A2"}), b: N(0, 200, {text: "B"})}));
    assert.equal(r.status, 200); assert.equal(r.json.replaced, 1); assert.equal(r.json.projects, 1);
    assert.deepEqual(t.app.store.list("projects/pimp/nodes").map(d => d.id + ":" + d.data.text), ["a:A2", "b:B"], "видалений у claude.ai блок не повернувся");
    assert.equal(t.app.store.count("projects/pimp/comments"), 0, "старі коментарі прибрано");
    const p = t.app.store.get("projects", "pimp");
    assert.equal(p.nodeCount, 2); assert.equal(p.thumb.length, 2);
    // без перезапису — пропуск
    r = await admin.post("/api/admin/import", bundle({z: N(0, 0)}));
    assert.equal(r.json.skipped, 1); assert.ok(!t.app.store.get("projects/pimp/nodes", "z"));
  } finally { await t.stop(); }
});

test("відкат пакета не повертає стрілок до блоків, видалених пізніше: без force — 409, з force — стрілку пропущено", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A", text: 'node n1 terminal "Старт"\nnode n2 process "Крок"\nnode n3 process "Інший"\nedge n1 -> n2\nedge n2 -> n3'});
    const tok = (await admin.post("/api/admin/tokens", {name: "agent", scope: "write"})).json.token;
    const ag = makeClient(t.base);
    let r = await ag.post("/api/projects/A/actions", {actions: [{do: "disconnect", from: "n1", to: "n2"}]}, {token: tok});
    const cs = r.json.changeset;
    await admin.del("/api/db/projects/A/nodes/n2");
    r = await admin.post(`/api/projects/A/changesets/${cs}/revert`, {});
    assert.equal(r.status, 409); assert.match(r.json.error, /стрілок ведуть до видалених блоків/); assert.equal(r.json.conflicts.length, 1);
    r = await admin.post(`/api/projects/A/changesets/${cs}/revert`, {force: true});
    assert.equal(r.status, 200); assert.equal(r.json.skipped.length, 1);
    assert.equal(t.app.store.count("projects/A/edges"), 0);
    r = await admin.get("/api/projects/A/validate");
    assert.ok(!r.json.issues.some(i => i.code === "edge_missing_node"));
  } finally { await t.stop(); }
});

test("мітки проєкту оновлюються відкладено: правки блоків не розсилають проєкт кожного разу, nodeCount точний при читанні, ревізія не змінюється", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    await admin.post("/api/batch", {ops: [0, 1, 2].map(i => ({op: "set", path: `projects/A/nodes/n${i}`, data: N(i * 300, 0)}))});
    await admin.get("/api/projects/A"); // дописати відкладене
    const s = await openStream(t.base, cookieOf(admin));
    await admin.post(`/api/stream/${s.cid}/sub`, {col: "projects", on: true});
    await admin.post(`/api/stream/${s.cid}/sub`, {col: "projects/A/nodes", on: true});
    for (let i = 0; i < 10; i++) await admin.patch("/api/db/projects/A/nodes/n" + (i % 3), {text: "Крок " + i});
    await new Promise(r => setTimeout(r, 300));
    assert.equal(s.events.filter(e => e.event === "change" && e.data.col === "projects/A/nodes").length, 10);
    assert.equal(s.events.filter(e => e.event === "change" && e.data.col === "projects").length, 0, "проєкт не розсилається з кожною правкою");
    // новий блок — nodeCount одразу правильний при читанні
    await admin.put("/api/db/projects/A/nodes/n9", N(0, 300));
    const rev = t.app.store.revOf("A");
    const ex = await admin.get("/api/projects/A/export");
    assert.equal(ex.json.project.nodeCount, 4);
    assert.equal(t.app.store.revOf("A"), rev, "службове оновлення міток не змінює ревізію (агентові не буде conflict)");
    const list = await admin.get("/api/projects");
    assert.equal(list.json.projects.find(p => p.id === "A").nodeCount, 4);
    // блоки інших аркушів не потрапляють у мініатюру
    await admin.put("/api/db/projects/A/nodes/s1", N(0, 0, {sheet: "sh2"}));
    assert.equal((await admin.get("/api/projects/A")).json.project.thumb.length, 4);
    // довге опитування не прокидається від службових міток
    const since = t.app.store.revOf("A");
    t.app.store.update("projects", "A", {updatedAt: 1}, {by: "system", norev: true});
    const t0 = Date.now(); const r = await admin.get(`/api/projects/A/changes?since=${since}&wait=1`);
    assert.ok(Date.now() - t0 >= 900, "чекав, а не відповів одразу"); assert.equal(r.json.changes.length, 0);
    s.close();
  } finally { await t.stop(); }
});

test("SSE: кадр зміни серіалізується раз, службові події не обганяють поставлені в чергу зміни", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const s1 = await openStream(t.base, cookieOf(admin)), s2 = await openStream(t.base, cookieOf(admin));
    for (const s of [s1, s2]) await admin.post(`/api/stream/${s.cid}/sub`, {col: "projects/A/nodes", on: true});
    let calls = 0; const orig = JSON.stringify;
    JSON.stringify = function (...a) { if (a[0] && a[0].col === "projects/A/nodes" && a[0].seq) calls++; return orig.apply(this, a); };
    try { t.app.store.set("projects/A/nodes", "x", N(0, 0), {by: "t"}); } finally { JSON.stringify = orig; }
    assert.equal(calls, 1, "один JSON.stringify на подію для всіх клієнтів");
    const c = t.app.hub.clients.get(s1.cid);
    t.app.store.set("projects/A/nodes", "y", N(0, 0), {by: "t"});
    t.app.hub.write(c, "access", {role: "admin"}); // синхронно після зміни
    await s1.waitFor(e => e.event === "access");
    const i = s1.events.findIndex(e => e.event === "change" && e.data.id === "y"), j = s1.events.findIndex(e => e.event === "access");
    assert.ok(i >= 0 && i < j, "зміна прийшла раніше за access");
    await s2.waitFor(e => e.event === "change" && e.data.id === "y");
    s1.close(); s2.close();
  } finally { await t.stop(); }
});

test("стиснення: сторінка br/gzip з ETag і 304, великий JSON — gzip", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    let r; for (let i = 0; i < 100; i++) { r = await raw(t.base, "/", {"accept-encoding": "br"}); if (r.headers["content-encoding"] === "br") break; await new Promise(res => setTimeout(res, 50)); } // brotli готується у фоні
    assert.equal(r.status, 200); assert.equal(r.headers["content-encoding"], "br"); assert.ok(r.headers.etag); assert.equal(r.headers.vary, "Accept-Encoding");
    const html = zlib.brotliDecompressSync(r.body);
    const plain = await raw(t.base, "/");
    assert.ok(!plain.headers["content-encoding"]); assert.deepEqual(plain.body, html);
    const gz = await raw(t.base, "/", {"accept-encoding": "gzip"});
    assert.deepEqual(zlib.gunzipSync(gz.body), html);
    r = await raw(t.base, "/", {"accept-encoding": "br", "if-none-match": r.headers.etag});
    assert.equal(r.status, 304); assert.equal(r.body.length, 0);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const nodes = {}; for (let i = 0; i < 300; i++) nodes["n" + i] = N(i, i, {text: "Крок номер " + i});
    await admin.post("/api/projects/A/import", {mode: "merge", nodes});
    r = await raw(t.base, "/api/db/projects/A/nodes", {cookie: cookieOf(admin), "accept-encoding": "gzip, deflate"});
    assert.equal(r.headers["content-encoding"], "gzip");
    assert.equal(JSON.parse(zlib.gunzipSync(r.body)).docs.length, 300);
    r = await raw(t.base, "/api/db/projects/A/nodes", {cookie: cookieOf(admin), "accept-encoding": "gzip;q=0"});
    assert.ok(!r.headers["content-encoding"]); assert.equal(JSON.parse(r.body).docs.length, 300);
    r = await raw(t.base, "/api/health", {"accept-encoding": "gzip"});
    assert.ok(!r.headers["content-encoding"], "малі відповіді не стискаються");
  } finally { await t.stop(); }
});

test("read_diagram: кеш зон дає той самий результат і скидається при зміні блоків; edit_diagram повертає лише свої проблеми", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const ops = [];
    for (let i = 0; i < 300; i++) ops.push({op: "set", path: `projects/A/nodes/n${i}`, data: N((i % 20) * 300, Math.floor(i / 20) * 200)});
    ops.push({op: "set", path: "projects/A/nodes/z1", data: {type: "zone", text: "Зона", x: -20, y: -40, w: 1400, h: 1000}});
    await admin.post("/api/batch", {ops});
    const m = new D.Model(t.app.store, "A");
    assert.equal(m.zoneOf("n0"), "z1"); assert.equal(m.zoneOf("n19"), null);
    m.addNode({type: "zone", text: "Зона 2", x: 5000, y: -40, w: 1400, h: 1000}, "");
    assert.ok(m.zoneOf("n19"), "нову зону видно одразу");
    m.removeNode("z1"); assert.equal(m.zoneOf("n0"), null);
    const tok = (await admin.post("/api/admin/tokens", {name: "a", scope: "write"})).json.token;
    const r = await t.api.post("/mcp", {jsonrpc: "2.0", id: 1, method: "tools/call", params: {name: "edit_diagram", arguments: {project: "A", actions: [{do: "update", node: "n5", text: "Нове"}]}}}, {token: tok});
    const sc = r.json.result.structuredContent;
    assert.ok(sc.issues.length <= 50); assert.ok(sc.issues.every(i => !i.nodes.length || i.nodes.includes("n5")));
    assert.equal(sc.issuesTruncated, true); assert.ok(sc.issueCounts.warning >= 299);
    assert.ok(r.text.length < 10000, "відповідь компактна: " + r.text.length);
    const v = await t.api.post("/mcp", {jsonrpc: "2.0", id: 2, method: "tools/call", params: {name: "validate_diagram", arguments: {project: "A", limit: 5, code: "isolated"}}}, {token: tok});
    const vc = v.json.result.structuredContent;
    assert.equal(vc.issues.length, 5); assert.ok(vc.total >= 300); assert.ok(vc.issues.every(i => i.code === "isolated")); assert.equal(vc.truncated, true);
    const rv = await admin.get("/api/projects/A/validate?level=info");
    assert.ok(rv.json.issues.every(i => i.level === "info")); assert.ok(rv.json.counts);
  } finally { await t.stop(); }
});

test("довге опитування: обрив з'єднання знімає очікування, не більше 2 одночасних на токен", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const tok = (await admin.post("/api/admin/tokens", {name: "a", scope: "read"})).json.token;
    const W = () => [...t.app.store.waiters.values()].reduce((a, s) => a + s.size, 0);
    const since = t.app.store.seq + 1000, ctls = [];
    for (let k = 0; k < 3; k++) {
      const ctl = new AbortController(); ctls.push(ctl);
      fetch(t.base + "/mcp", {method: "POST", signal: ctl.signal, headers: {authorization: "Bearer " + tok, "content-type": "application/json"}, body: JSON.stringify(Array.from({length: 10}, (_, i) => ({jsonrpc: "2.0", id: i, method: "tools/call", params: {name: "get_changes", arguments: {project: "A", since, wait_seconds: 25}}})))}).catch(() => {});
    }
    await new Promise(r => setTimeout(r, 400));
    assert.equal(W(), 2, "одне очікування на пакет і не більше двох на токен");
    ctls.forEach(c => c.abort());
    const t0 = Date.now(); while (W() && Date.now() - t0 < 1000) await new Promise(r => setTimeout(r, 20));
    assert.equal(W(), 0, "після обриву очікувачів немає");
    // зміна будить очікувача
    const p = makeClient(t.base).get(`/api/projects/A/changes?since=${t.app.store.revOf("A")}&wait=10`, {token: tok});
    await new Promise(r => setTimeout(r, 100));
    await admin.put("/api/db/projects/A/nodes/n1", N(0, 0));
    const r = await p; assert.equal(r.json.changes.length, 1);
  } finally { await t.stop(); }
});

test("кеш документів SQLite обмежений за байтами: великі документи не кешуються", { skip: process.env.STORE === "json" }, async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const chunk = "x".repeat(100 * 1024);
    await admin.post("/api/batch", {ops: [0, 1, 2, 3].map(i => ({op: "set", path: `projects/A/verdata/v${i}`, data: {d: chunk}}))});
    await admin.get("/api/db/projects/A/verdata");
    const st = t.app.store;
    assert.ok(![...st.cache.keys()].some(k => k.includes("verdata")));
    assert.ok(st.cacheBytes < 64 * 1024 * 1024);
    st.get("projects", "A");
    assert.equal(st.cache.get("projects\0A").h, 1, "звернення позначає документ (другий шанс при витісненні)");
    // витіснення: понад ліміт байтів кеш зменшується, позначені документи переживають перший прохід
    for (let i = 0; i < 3000; i++) st._cacheSet("t\0" + i, {i}, 30 * 1024);
    assert.ok(st.cacheBytes <= 64 * 1024 * 1024); assert.ok(st.cache.size < 3000);
    assert.equal(st.get("projects", "A").name, "A");
  } finally { await t.stop(); }
});

test("квоти: невідома колекція — 400, вкладення понад квоту — 413, мало місця на диску — 507 (видаляти можна)", async () => {
  let t = await startApp({FILE_QUOTA_MB: "0.01"}); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    let r = await admin.put("/api/db/projects/A/junk/x", {a: 1});
    assert.equal(r.status, 400); assert.match(r.json.error, /Невідома колекція/);
    r = await admin.put("/api/db/projects/A/nodes/n1/sub/x", {a: 1});
    assert.equal(r.status, 400);
    r = await admin.post("/api/files/A?name=a.txt", Buffer.from("a".repeat(6000)), {headers: {"content-type": "text/plain"}});
    assert.equal(r.status, 201);
    r = await admin.post("/api/files/A?name=b.txt", Buffer.from("b".repeat(6000)), {headers: {"content-type": "text/plain"}});
    assert.equal(r.status, 413); assert.match(r.json.error, /квоту вкладень/);
  } finally { await t.stop(); }
  t = await startApp({MIN_FREE_MB: String(1e12)}); try {
    const admin = await setupAdmin(t);
    let r = await admin.post("/api/projects", {id: "A", name: "A"});
    assert.equal(r.status, 507); assert.match(r.json.error, /Мало місця/);
    t.app.store.set("projects", "B", {name: "B"}); t.app.store.set("projects/B/nodes", "n1", N(0, 0));
    r = await admin.del("/api/db/projects/B/nodes/n1");
    assert.equal(r.status, 204, "видалення дозволене");
  } finally { await t.stop(); }
});

test("резервна копія і експорт потоком: копія відновлюється, експорт читається (gzip і без)", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "Склад \"Північ\"", text: 'node a terminal "Старт"\nnode b process "Крок"\nedge a -> b'});
    await admin.put("/api/db/templates/t1", {name: "Шаблон", kind: "project", data: {nodes: {}}});
    const before = t.app.store.snapshot().data;
    const b = await t.app.backups.run("manual");
    const bundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(t.app.backups.pathOf(b.name))));
    assert.equal(bundle.kind, "studio-backup"); assert.deepEqual(bundle.db.data, before); assert.ok(bundle.auth.users);
    assert.ok(!fs.readdirSync(path.join(t.dir, "backups")).some(f => f.endsWith(".tmp")));
    await admin.del("/api/db/projects/A/nodes/b");
    const r = await admin.call("POST", "/api/admin/restore", zlib.gzipSync(JSON.stringify(bundle)), {raw: true, headers: {"content-type": "application/gzip"}});
    assert.equal(r.status, 200);
    assert.ok(t.app.store.get("projects/A/nodes", "b"), "відновлено");
    const ex = await raw(t.base, "/api/admin/export", {cookie: cookieOf(admin), "accept-encoding": "gzip"});
    assert.equal(ex.headers["content-encoding"], "gzip");
    const j = JSON.parse(zlib.gunzipSync(ex.body));
    assert.equal(j.kind, "studio-export"); assert.equal(j.projects.A.project.name, 'Склад "Північ"'); assert.deepEqual(Object.keys(j.projects.A.nodes).sort(), ["a", "b"]); assert.ok(j.templates.t1);
    const ex2 = await admin.get("/api/admin/export");
    assert.deepEqual(ex2.json.projects.A.edges, j.projects.A.edges);
  } finally { await t.stop(); }
});

test("файли стану: порожній auth.json — старт з .bak; зіпсований webhooks.json без копії не перезаписується", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-state-"));
  const quiet = {log() {}, error() {}};
  const mk = () => createApp({dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off", STUDIO_PASSWORD: "Adm1n-Pass!", STORE: process.env.STORE || ""}, log: quiet});
  const origErr = console.error; console.error = () => {};
  try {
    let app = mk(); await app.init(); app.webhooks.create({url: "https://x.example/h"}); app.auth.saveNow(); await app.close();
    app = mk(); await app.init(); app.auth.saveNow(); app.webhooks.save(); await app.close(); // з'являються .bak
    assert.ok(fs.existsSync(path.join(dir, "auth.json.bak")));
    fs.writeFileSync(path.join(dir, "auth.json"), "");
    app = mk(); await app.init();
    assert.equal(app.auth.listUsers().length, 1, "користувачі з auth.json.bak");
    assert.ok(fs.readdirSync(dir).some(f => f.startsWith("auth.json.corrupt-")));
    await app.close();
    fs.rmSync(path.join(dir, "webhooks.json.bak"), {force: true});
    fs.writeFileSync(path.join(dir, "webhooks.json"), '{"hooks":[{"id":');
    app = mk(); await app.init();
    assert.equal(app.webhooks.readOnly, true);
    assert.throws(() => app.webhooks.create({url: "https://y.example/h"}), e => e.status === 503);
    const corrupt = fs.readdirSync(dir).find(f => f.startsWith("webhooks.json.corrupt-"));
    assert.equal(fs.readFileSync(path.join(dir, corrupt), "utf8"), '{"hooks":[{"id":', "пошкоджений файл збережено як є");
    assert.ok(!fs.existsSync(path.join(dir, "webhooks.json")), "порожнім списком не перезаписано");
    await app.close();
    fs.writeFileSync(path.join(dir, "auth.json"), "{"); fs.rmSync(path.join(dir, "auth.json.bak"));
    assert.throws(() => mk(), /auth\.json пошкоджено/, "без копії сервер не стартує «без користувачів»");
  } finally { console.error = origErr; fs.rmSync(dir, {recursive: true, force: true}); }
});

/* ---------- рецензія B4: регресії ---------- */
test("перезапис пакетом без files (експорт сервера) не видаляє вкладень проєкту", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A", nodes: {a: N(0, 0)}});
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    const up = await admin.call("POST", "/api/files/A?name=x.png", png, {headers: {"content-type": "image/png"}, raw: true});
    assert.equal(up.status, 201);
    const ex = await admin.get("/api/admin/export");
    assert.ok(!("files" in ex.json.projects.A));
    const r = await admin.post("/api/admin/import?mode=overwrite", ex.json);
    assert.equal(r.status, 200); assert.equal(r.json.replaced >= 1, true);
    assert.ok(t.app.store.get("projects/A/files", up.json.id), "опис вкладення лишився");
    assert.equal((await admin.get(`/api/files/A/${up.json.id}`)).status, 200, "файл на диску лишився");
  } finally { await t.stop(); }
});

test("довге опитування одним токеном за трьома проєктами: усі три чекають, а не відповідають одразу", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    for (const id of ["A", "B", "C"]) await admin.post("/api/projects", {id, name: id});
    const tok = (await admin.post("/api/admin/tokens", {name: "a", scope: "read"})).json.token;
    const t0 = Date.now();
    const out = await Promise.all(["A", "B", "C"].map(pid => admin.get(`/api/projects/${pid}/changes?since=${t.app.store.seq + 1000}&wait=1`, {token: tok}).then(() => Date.now() - t0)));
    assert.ok(out.every(ms => ms >= 900), "кожне опитування чекало: " + out.join(","));
  } finally { await t.stop(); }
});

test("заміна лише блоків (без edges) — стрілки видалених блоків входять у пакет змін і повертаються відкатом", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A", nodes: {a: N(0, 0), b: N(0, 200)}, edges: {e: {from: "a", to: "b"}}});
    let r = await admin.post("/api/projects/A/import", {nodes: {c: N(0, 0)}});
    assert.equal(r.status, 200); assert.equal(t.app.store.count("projects/A/edges"), 0);
    r = await admin.post(`/api/projects/A/changesets/${r.json.changeset}/revert`, {});
    assert.equal(r.status, 200);
    assert.deepEqual(t.app.store.list("projects/A/nodes").map(d => d.id), ["a", "b"]);
    assert.deepEqual(t.app.store.list("projects/A/edges").map(d => d.id), ["e"], "стрілку повернуто");
  } finally { await t.stop(); }
});

test("SSE: черга кадрів рахується в ліміт буфера — клієнт, що не читає, закривається під час великого імпорту", async () => {
  const t = await startApp(); try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id: "A", name: "A"});
    const res = await new Promise(r => http.get(t.base + "/api/stream", {headers: {cookie: cookieOf(admin)}}, r));
    const cid = await new Promise(r => { let b = ""; const on = d => { b += d; const m = /"cid":"(\w+)"/.exec(b); if (m) { res.off("data", on); res.pause(); r(m[1]); } }; res.on("data", on); });
    assert.equal((await admin.post(`/api/stream/${cid}/sub`, {col: "projects/A/nodes"})).status, 200);
    const nodes = {}; for (let i = 0; i < 12000; i++) nodes["n" + i] = N(i, 0, {text: "Крок " + i + " ".repeat(400)});
    assert.equal((await admin.post("/api/projects/A/import", {mode: "merge", nodes})).status, 200);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(t.app.hub.clients.has(cid), false, "клієнта закрито, а не накопичено МБ кадрів");
    assert.equal(t.app.hub.pend.size, 0);
    res.destroy();
  } finally { await t.stop(); }
});

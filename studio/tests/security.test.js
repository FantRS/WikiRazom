"use strict";
/* Регресійні тести за результатами код-рев'ю: кожен відтворює конкретну помилку */
const test = require("node:test");
const assert = require("node:assert");
const net = require("net");
const {startApp, makeClient, setupAdmin, openStream} = require("./helpers");

async function mkUser(admin, login, role = "editor", access = "all") {
  const r = await admin.post("/api/admin/users", {login, name: login, password: "Pass-" + login + "-1", role, access});
  assert.equal(r.status, 201, r.text);
  const c = makeClient(admin.base);
  assert.equal((await c.post("/api/auth/login", {login, password: "Pass-" + login + "-1"})).status, 200);
  return {c, id: r.json.id};
}
const put = (c, p, d) => c.put("/api/db/" + p, d);

test("паралельне створення адміністратора не дає дублікатів", async () => {
  const t = await startApp();
  const rs = await Promise.all([1, 2, 3].map(() => t.api.post("/api/auth/setup", {login: "admin", name: "A", password: "Adm1n-Pass!"})));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409]);
  assert.equal(t.app.auth.listUsers().length, 1);
  await t.stop();
});

test("блокування входу: пачка паралельних невірних паролів і підроблений X-Forwarded-For", async () => {
  const t = await startApp({TRUST_PROXY: "1"});
  await setupAdmin(t);
  const codes = (await Promise.all(Array.from({length: 40}, (_, i) => makeClient(t.base).post("/api/auth/login", {login: "admin", password: "wrong-" + i}, {headers: {"x-forwarded-for": "10.0.0." + i + ", 203.0.113.9"}})))).map(r => r.status);
  assert.ok(codes.includes(429), "має спрацювати блокування: " + [...new Set(codes)]);
  assert.ok(!codes.includes(200));
  await t.stop();
});

test("успішний вхід скидає лічильник помилок", async () => {
  const t = await startApp();
  await setupAdmin(t);
  for (let i = 0; i < 4; i++) assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "bad-pass-" + i})).status, 401);
  assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "Adm1n-Pass!"})).status, 200);
  assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "bad-again"})).status, 401);
  assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "Adm1n-Pass!"})).status, 200);
  await t.stop();
});

test("чужий коментар не можна затерти через PUT, чужий голос не можна прибрати", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "A", name: "A"});
  const e1 = await mkUser(admin, "ed1"), e2 = await mkUser(admin, "ed2");
  assert.equal((await put(e1.c, "projects/A/comments/c1", {node: "n1", text: "Важливий текст", at: 1})).status, 200);
  assert.equal((await put(e2.c, "projects/A/comments/c1", {resolved: true})).status, 403);
  assert.equal((await e2.c.del("/api/db/projects/A/comments/c1")).status, 403);
  assert.equal((await e2.c.patch("/api/db/projects/A/comments/c1", {resolved: true})).status, 200);
  assert.equal((await e2.c.patch("/api/db/projects/A/comments/c1", {text: "підміна"})).status, 403);
  assert.equal(t.app.store.get("projects/A/comments", "c1").text, "Важливий текст");
  assert.equal((await put(e1.c, "projects/A/votes/n1__" + e1.id, {node: "n1", v: "up"})).status, 200);
  assert.equal((await e2.c.del("/api/db/projects/A/votes/n1__" + e1.id)).status, 403);
  assert.equal((await e1.c.del("/api/db/projects/A/votes/n1__" + e1.id)).status, 204);
  await t.stop();
});

test("доступ до видаленого проєкту не переходить до нового з тим самим id", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "Z", name: "Z"});
  const u = await mkUser(admin, "limited", "editor", ["Z"]);
  const tok = (await admin.post("/api/admin/tokens", {name: "t", scope: "read", projects: ["Z"]})).json.token;
  assert.equal((await u.c.get("/api/db/projects/Z/nodes")).status, 200);
  assert.equal((await admin.del("/api/db/projects/Z")).status, 204);
  await admin.post("/api/projects", {id: "Z", name: "Новий приватний"});
  await put(admin, "projects/Z/nodes/n1", {type: "process", text: "секрет"});
  assert.equal((await u.c.get("/api/db/projects/Z/nodes")).status, 403);
  assert.equal((await makeClient(t.base).get("/api/db/projects/Z/nodes", {token: tok})).status, 403);
  await t.stop();
});

test("потік SSE закривається, коли користувача вимкнено, і не показує події після відкликання доступу", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "P", name: "P"});
  const u = await mkUser(admin, "watcher", "editor", ["P"]);
  const cookie = Object.entries(u.c.jar).map(([k, v]) => `${k}=${v}`).join("; ");
  const st = await openStream(t.base, cookie);
  assert.equal((await u.c.post(`/api/stream/${st.cid}/sub`, {col: "projects/P/nodes"})).status, 200);
  await put(admin, "projects/P/nodes/n1", {text: "one"});
  await st.waitFor(e => e.event === "change" && e.data.id === "n1");
  await admin.patch("/api/admin/users/" + u.id, {access: []});
  await put(admin, "projects/P/nodes/n2", {text: "two"});
  await new Promise(r => setTimeout(r, 300));
  assert.ok(!st.events.some(e => e.event === "change" && e.data.id === "n2"), "після відкликання доступу події не надходять");
  st.close();
  await t.stop();
});

test("токен лише для читання може підписуватися на потік", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "P", name: "P"});
  const tok = (await admin.post("/api/admin/tokens", {name: "ro", scope: "read"})).json.token;
  const st = await openStream(t.base, null, tok);
  const c = makeClient(t.base);
  assert.equal((await c.post(`/api/stream/${st.cid}/sub`, {col: "projects/P/nodes"}, {token: tok})).status, 200);
  assert.equal((await c.put("/api/db/projects/P/nodes/x", {a: 1}, {token: tok})).status, 403);
  st.close(); await t.stop();
});

test("токен із некоректним терміном дії відхиляється", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  assert.equal((await admin.post("/api/admin/tokens", {name: "x", scope: "read", expiresAt: "2020-01-01"})).status, 400);
  assert.equal((await admin.post("/api/admin/tokens", {name: "x", scope: "read", expiresAt: "не дата"})).status, 400);
  const ok = await admin.post("/api/admin/tokens", {name: "x", scope: "read", expiresAt: new Date(Date.now() + 864e5).toISOString()});
  assert.equal(ok.status, 201); assert.ok(ok.json.info.expiresAt > Date.now());
  await t.stop();
});

test("__proto__, constructor у шляхах та тілі не забруднюють прототипи", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  assert.equal((await put(admin, "__proto__/zz", {polluted: 1})).status, 400);
  assert.equal((await put(admin, "constructor/x", {a: 1})).status, 400);
  assert.equal(({}).zz, undefined);
  await admin.post("/api/projects", {id: "P", name: "P"});
  await admin.patch("/api/db/projects/P", JSON.parse('{"__proto__":{"isAdmin":true},"a":1}'));
  assert.equal(({}).isAdmin, undefined);
  assert.equal(t.app.store.get("projects", "P").isAdmin, undefined);
  assert.equal((await admin.post("/api/projects", {id: "toString", name: "x"})).status, 201, "toString — звичайний id");
  await t.stop();
});

test("Studio не зберігає вкладення за недоступності сканера", async () => {
  let scanned = false;
  const t = await startApp({}, async bytes => {
    scanned = bytes.toString() === "scan me";
    throw Object.assign(new Error("Unavailable"), {status:503});
  });
  try {
    const admin = await setupAdmin(t);
    await admin.post("/api/projects", {id:"P",name:"P"});
    const r = await admin.post("/api/files/P?name=test.txt", Buffer.from("scan me"), {headers:{"content-type":"text/plain"}});
    assert.equal(r.status,503);
    assert.ok(scanned);
    assert.equal(t.app.store.count("projects/P/files"),0);
  } finally { await t.stop(); }
});

test("непідтримуваний Content-Type на кшталт constructor не проходить у вкладення", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "P", name: "P"});
  const r = await admin.post("/api/files/P?name=a.bin", Buffer.from("xyz"), {headers: {"content-type": "constructor"}});
  assert.equal(r.status, 415);
  await t.stop();
});

test("некоректний cookie не ламає API; %-шлях дає 400 замість 500", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  const r = await fetch(t.base + "/api/health", {headers: {cookie: "x=%E0%A4%A"}});
  assert.equal(r.status, 200);
  assert.equal((await admin.get("/api/files/P%/x")).status, 400);
  assert.equal((await admin.post("/api/batch", {ops: [null]})).status, 400);
  await t.stop();
});

test("завелике тіло: клієнт отримує 413, а не розрив з'єднання", async () => {
  const t = await startApp();
  const r = await fetch(t.base + "/api/auth/login", {method: "POST", headers: {"content-type": "application/json"}, body: Buffer.alloc(3 * 1024 * 1024, 97)});
  assert.equal(r.status, 413);
  await t.stop();
});

test("сервер не падає, коли файл видаляють під час скачування", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "P", name: "P"});
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200000, 1)]);
  const f = (await admin.post("/api/files/P?name=a.png", png, {headers: {"content-type": "image/png"}})).json;
  await Promise.all(Array.from({length: 20}, async () => { const g = admin.get(`/api/files/P/${f.id}`).catch(() => null); /* обірване скачування — нормально, сервер має жити */ const d = admin.del(`/api/files/P/${f.id}`); await Promise.all([g, d]); }));
  assert.equal((await admin.get("/api/health")).status, 200);
  await t.stop();
});

test("відновлення з копії без адміністратора відхиляється", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  const bundle = t.app.backups.bundle(); bundle.auth = {users: {}, tokens: {}};
  await assert.rejects(() => t.app.backups.restore(bundle), /адміністратор/);
  assert.equal((await admin.get("/api/admin/users")).status, 200);
  await t.stop();
});

test("імпорт пакета claude.ai переносить вкладення на диск сервера, підроблені відхиляє", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)]);
  const bundle = {kind: "studio-export", version: 2, projects: {IMP: {project: {name: "З claude.ai"}, nodes: {n1: {type: "process", text: "x", x: 0, y: 0, w: 100, h: 60}}, files: {
    f1: {name: "скрін.png", type: "image/png", node: "n1", at: 5, data: "data:image/png;base64," + png.toString("base64")},
    f2: {name: "фейк.png", type: "image/png", node: "n1", data: "data:image/png;base64," + Buffer.from("не png").toString("base64")},
    f3: {name: "x.exe", type: "application/x-msdownload", data: "data:application/x-msdownload;base64,AAAA"}}}}};
  const r = await admin.post("/api/admin/import", bundle);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.files, 1); assert.equal(r.json.filesSkipped, 2);
  const g = await admin.get("/api/files/IMP/f1");
  assert.equal(g.status, 200); assert.equal(g.headers.get("content-type"), "image/png");
  assert.equal((await admin.get("/api/files/IMP/f2")).status, 404);
  await t.stop();
});

/* ===== B3: безпека й авторизація сервера ===== */
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");

test("X-Forwarded-For від недовіреного з'єднання ігнорується; блокування облікового запису з будь-яких адрес", async () => {
  const t = await startApp({TRUST_PROXY: "10.9.9.9"}); // наш проксі — інша адреса, тож тестовий клієнт (127.0.0.1) не довірений
  await setupAdmin(t);
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "bad-" + i}, {headers: {"x-forwarded-for": "198.51.100." + i}})).status);
  assert.ok(codes.slice(5).every(c => c === 429), "IP з X-Forwarded-For не мав врахуватися: " + codes);
  await t.stop();
  const t2 = await startApp({TRUST_PROXY: "1"});
  await setupAdmin(t2);
  const c2 = [];
  for (let i = 0; i < 24; i++) c2.push((await makeClient(t2.base).post("/api/auth/login", {login: "Admin", password: "bad-" + i}, {headers: {"x-forwarded-for": "203.0.113." + i}})).status);
  assert.deepEqual([...new Set(c2.slice(0, 20))], [401]); assert.deepEqual([...new Set(c2.slice(20))], [429]);
  const r = await makeClient(t2.base).post("/api/auth/login", {login: "admin", password: "Adm1n-Pass!"}, {headers: {"x-forwarded-for": "192.0.2.1"}});
  assert.equal(r.status, 429); assert.match(r.json.error, /Забагато спроб/);
  // пробіли навколо логіна (findByLogin їх обрізає) не дають окремого лічильника в обхід блокування
  assert.equal((await makeClient(t2.base).post("/api/auth/login", {login: " admin ", password: "Adm1n-Pass!"}, {headers: {"x-forwarded-for": "192.0.2.2"}})).status, 429);
  await t2.stop();
});

test("потік входів під неіснуючими логінами не гальмує справжній вхід (черга scrypt)", async () => {
  const t = await startApp({TRUST_PROXY: "1"});
  try {
    await setupAdmin(t);
    const flood = Promise.all(Array.from({length: 300}, (_, i) => makeClient(t.base).post("/api/auth/login", {login: "nobody" + i, password: "x"}, {headers: {"x-forwarded-for": `203.0.${i >> 8}.${i & 255}`}})));
    await new Promise(r => setTimeout(r, 80));
    const t0 = Date.now();
    const ok = await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "Adm1n-Pass!"}, {headers: {"x-forwarded-for": "192.0.2.77"}});
    const dt = Date.now() - t0;
    assert.equal(ok.status, 200); assert.ok(dt < 1500, "вхід тривав " + dt + " мс");
    assert.ok((await flood).every(r => r.status === 401 || r.status === 429));
  } finally { await t.stop(); }
});

test("відновлення: пошкоджена копія відхиляється до будь-яких змін; запис під час відновлення — 503; файли без опису — у карантин", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "A", name: "A"});
  const good = t.app.backups.bundle();
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
  const up = (await admin.post("/api/files/A?name=a.png", png, {headers: {"content-type": "image/png"}})).json;
  const bad = JSON.parse(JSON.stringify(good)); bad.auth.users.u_bad = {id: "u_bad", name: "bad", role: "viewer"};
  let r = await admin.post("/api/admin/restore", Buffer.from(JSON.stringify(bad)), {headers: {"content-type": "application/json"}});
  assert.equal(r.status, 400); assert.match(r.json.error, /Пошкоджена резервна копія/);
  for (const mut of [b => { b.auth.users.u_x = {...Object.values(b.auth.users)[0], id: "u_x"}; }, b => { Object.values(b.auth.users)[0].role = "root"; }, b => { b.auth.tokens.t1 = {id: "t1", hash: "h", scope: "all"}; }]) {
    const b = JSON.parse(JSON.stringify(good)); mut(b);
    assert.equal((await admin.post("/api/admin/restore", Buffer.from(JSON.stringify(b)), {headers: {"content-type": "application/json"}})).status, 400);
  }
  assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "admin", password: "Adm1n-Pass!"})).status, 200);
  assert.equal((await makeClient(t.base).post("/api/auth/login", {login: "nosuch", password: "whatever1"})).status, 401);
  // поки триває відновлення, записи відхиляються
  t.app.backups.restoring = true;
  assert.equal((await admin.put("/api/db/projects/A/nodes/n1", {type: "process", text: "x"})).status, 503);
  t.app.backups.restoring = false;
  // gzip-бомба не розпаковується без меж (тут — просто некоректний gzip)
  assert.equal((await admin.post("/api/admin/restore", Buffer.from([0x1f, 0x8b, 1, 2, 3]), {headers: {"content-type": "application/gzip"}})).status, 400);
  r = await admin.post("/api/admin/restore", Buffer.from(JSON.stringify(good)), {headers: {"content-type": "application/json"}});
  assert.equal(r.status, 200, r.text);
  assert.ok(!fs.existsSync(`${t.dir}/files/A/${up.id}`)); assert.ok(fs.existsSync(`${t.dir}/files-orphaned/A/${up.id}`));
  // відкат відновлення (копія «перед відновленням») повертає і файл
  const before = JSON.parse(require("zlib").gunzipSync(fs.readFileSync(`${t.dir}/backups/${t.app.backups.list()[0].name}`))); // найновіша — «перед відновленням»
  assert.ok(before.db.data["projects/A/files"][up.id]);
  await t.app.backups.restore(before);
  assert.equal((await admin.get(`/api/files/A/${up.id}`)).status, 200);
  const names = t.app.backups.list().map(x => x.name);
  assert.equal(new Set(names).size, names.length); assert.ok(names.every(n => /^studio-\d{8}-\d{6}-\d{3}-[0-9a-f]{4}\.json\.gz$/.test(n)));
  await t.stop();
});

test("OIDC: вхід прив'язаний до браузера (login CSRF), пошта з «+» і довга пошта входять", async () => {
  let email = "", nonce = "", url = "";
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/.well-known/openid-configuration") return res.end(JSON.stringify({issuer: url, authorization_endpoint: url + "/auth", token_endpoint: url + "/token"}));
    if (u.pathname === "/token") { req.resume(); req.on("end", () => res.end(JSON.stringify({id_token: "x." + Buffer.from(JSON.stringify({iss: url, aud: "cid", exp: Math.floor(Date.now() / 1000) + 300, nonce, email, email_verified: true, name: "Іван"})).toString("base64url") + ".y"}))); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise(r => mock.listen(0, "127.0.0.1", r)); url = `http://127.0.0.1:${mock.address().port}`;
  const t = await startApp({OIDC_CLIENT_ID: "cid", OIDC_CLIENT_SECRET: "s", OIDC_ISSUER: url, PUBLIC_URL: "http://studio.local", OIDC_DEFAULT_ROLE: "editor"});
  try {
    await setupAdmin(t);
    const start = async c => { const r = await c.get("/api/auth/oidc/start"); assert.match(r.headers.get("set-cookie"), /studio_oidc=[^;]+; HttpOnly; SameSite=Lax; Path=\/api\/auth\/oidc; Max-Age=600/); const l = new URL(r.headers.get("location")); nonce = l.searchParams.get("nonce"); return l.searchParams.get("state"); };
    email = "attacker@example.org";
    const attacker = makeClient(t.base), state = await start(attacker), victim = makeClient(t.base);
    const r = await victim.get(`/api/auth/oidc/callback?code=x&state=${state}`);
    assert.equal(r.status, 400); assert.equal((await victim.get("/api/auth/me")).json.user, null);
    for (const e of ["ivan.petrenko+wms@example.org", "a".repeat(64) + "@" + "logistics-department.example.org"]) {
      email = e; const c = makeClient(t.base), st = await start(c);
      const ok = await c.get(`/api/auth/oidc/callback?code=x&state=${st}`);
      assert.equal(ok.status, 302, ok.text);
      assert.equal((await c.get("/api/auth/me")).json.user.login, e);
    }
  } finally { await t.stop(); mock.close(); }
});

test("журнал і версії: автора ставить сервер, чужий запис не переписати; глибокий JSON — 400, а не 500", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "A", name: "A"});
  const a = await mkUser(admin, "alice"), b = await mkUser(admin, "bob");
  assert.equal((await put(a.c, "projects/A/log/l1", {at: 1, add: 1, by: b.id})).status, 200);
  assert.equal(t.app.store.get("projects/A/log", "l1").by, a.id);
  assert.equal((await put(b.c, "projects/A/log/l1", {at: 2, del: 999})).status, 403);
  assert.equal((await b.c.patch("/api/db/projects/A/log/l1", {del: 999})).status, 403);
  assert.equal((await b.c.del("/api/db/projects/A/log/l1")).status, 204); // підрізання журналу дозволене
  assert.equal((await put(b.c, "projects/A/versions/v1", {name: "Затверджено", at: 1, by: a.id, nodes: {}, edges: {}})).status, 200);
  assert.equal(t.app.store.get("projects/A/versions", "v1").by, b.id);
  assert.equal((await put(a.c, "projects/A/versions/v1", {name: "підміна", at: 1})).status, 403);
  assert.equal((await b.c.patch("/api/db/projects/A/versions/v1", {name: "Нова назва", by: a.id})).status, 200);
  assert.equal(t.app.store.get("projects/A/versions", "v1").by, b.id);
  const deep = '{"type":"process","text":"x","meta":' + '{"a":'.repeat(5000) + "1" + "}".repeat(5000) + "}";
  let r = await admin.call("PUT", "/api/db/projects/A/nodes/deep", deep, {raw: true, headers: {"content-type": "application/json"}});
  assert.equal(r.status, 400); assert.match(r.json.error, /занадто вкладений/);
  r = await admin.call("POST", "/api/batch", '{"ops":[{"op":"set","path":"projects/A/nodes/d2","data":' + '{"a":'.repeat(5000) + "1" + "}".repeat(5000) + "}]}", {raw: true, headers: {"content-type": "application/json"}});
  assert.equal(r.status, 400);
  r = await admin.post("/api/projects/A/actions", {actions: [{do: "add_step", text: "x", fields: JSON.parse('{"a":'.repeat(40) + "1" + "}".repeat(40))}]});
  assert.equal(r.status, 400);
  assert.equal((await put(admin, "projects/A/nodes/ok", {type: "process", text: "x", fields: {sla: "4 год"}})).status, 200);
  await t.stop();
});

test("перший запуск: створити адміністратора з мережі можна лише з кодом налаштування", async () => {
  const t = await startApp();
  const remote = {headers: {"x-forwarded-for": "203.0.113.5"}};
  assert.equal((await t.api.get("/api/health", remote)).json.setup, "token");
  assert.equal((await t.api.get("/api/health")).json.setup, true);
  let r = await t.api.post("/api/auth/setup", {login: "admin", name: "A", password: "Adm1n-Pass!"}, remote);
  assert.equal(r.status, 403); assert.equal(r.json.code, "setup_token");
  r = await t.api.post("/api/auth/setup", {login: "admin", name: "A", password: "Adm1n-Pass!", setupToken: "wrong"}, remote);
  assert.equal(r.status, 403);
  r = await t.api.post("/api/auth/setup", {login: "admin", name: "A", password: "Adm1n-Pass!", setupToken: t.app.getSetupToken()}, remote);
  assert.equal(r.status, 200, r.text);
  assert.equal((await t.api.get("/api/health", remote)).json.setup, false);
  await t.stop();
  const t2 = await startApp({SETUP_TOKEN: "my-code"});
  assert.equal((await t2.api.post("/api/auth/setup", {login: "admin", password: "Adm1n-Pass!", setupToken: "my-code"}, remote)).status, 200);
  await t2.stop();
});

test("MCP: некоректний URI ресурсу, id-об'єкт, пакети лише для старих версій протоколу", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  await admin.post("/api/projects", {id: "A", name: "A"});
  const tok = (await admin.post("/api/admin/tokens", {name: "agent", scope: "write"})).json.token;
  const c = makeClient(t.base);
  let r = await c.post("/mcp", {jsonrpc: "2.0", id: 1, method: "resources/read", params: {uri: "studio://project/%E0%A4%A"}}, {token: tok});
  assert.equal(r.json.error.code, -32602); assert.match(r.json.error.message, /Некоректний URI ресурсу/);
  r = await c.post("/mcp", {jsonrpc: "2.0", id: {x: 1}, method: "ping"}, {token: tok});
  assert.equal(r.json.error.code, -32600); assert.equal(r.json.id, null);
  const batch = [{jsonrpc: "2.0", id: 1, method: "ping"}, {jsonrpc: "2.0", id: 2, method: "ping"}];
  assert.equal((await c.post("/mcp", batch, {token: tok})).status, 200);
  r = await c.post("/mcp", batch, {token: tok, headers: {"mcp-protocol-version": "2025-06-18"}});
  assert.equal(r.status, 400); assert.equal(r.json.error.code, -32600);
  await t.stop();
});

test("вебхук підписує час і id доставки (захист від повтору)", async () => {
  const got = [];
  const recv = http.createServer((req, res) => { const c = []; req.on("data", d => c.push(d)); req.on("end", () => { got.push({h: req.headers, body: Buffer.concat(c)}); res.end("ok"); }); });
  await new Promise(r => recv.listen(0, "127.0.0.1", r));
  const t = await startApp({WEBHOOK_ALLOW_PRIVATE: "1"});
  try {
    const admin = await setupAdmin(t);
    const wh = (await admin.post("/api/admin/webhooks", {url: `http://127.0.0.1:${recv.address().port}/hook`})).json;
    assert.equal((await admin.post(`/api/admin/webhooks/${wh.id}/test`, {})).json.ok, true);
    const {h, body} = got[0], ts = h["x-studio-timestamp"], d = h["x-studio-delivery"];
    assert.ok(Math.abs(Date.now() / 1000 - +ts) < 300); assert.match(d, /^d_/);
    assert.equal(h["x-studio-signature-v2"], "sha256=" + crypto.createHmac("sha256", wh.secret).update(`${ts}.${d}.${body}`).digest("hex"));
    assert.equal(h["x-studio-signature"], "sha256=" + crypto.createHmac("sha256", wh.secret).update(body).digest("hex"));
  } finally { await t.stop(); recv.close(); }
});

test("проєкт остаточно видаляє лише адміністратор; кошик за часом сервера; очищення кошика через 30 днів", async () => {
  const t = await startApp();
  const admin = await setupAdmin(t);
  for (const id of ["A", "B"]) { await admin.post("/api/projects", {id, name: id}); await put(admin, `projects/${id}/nodes/n1`, {type: "process", text: "Крок", x: 0, y: 0, w: 200, h: 80}); }
  const bob = await mkUser(admin, "bob", "editor", ["A"]);
  let r = await bob.c.del("/api/db/projects/A");
  assert.equal(r.status, 403); assert.match(r.json.error, /кошик/);
  assert.ok(t.app.store.get("projects", "A")); assert.equal(t.app.store.list("projects/A/nodes").length, 1);
  assert.equal((await bob.c.post("/api/batch", {ops: [{op: "delete", path: "projects/A"}]})).status, 403);
  const tok = (await admin.post("/api/admin/tokens", {name: "agent", scope: "write", projects: ["B"]})).json.token;
  assert.equal((await makeClient(t.base).del("/api/db/projects/B", {token: tok})).status, 403);
  assert.ok(t.app.store.get("projects", "B"));
  // у кошик — можна, але час ставить сервер
  const t0 = Date.now();
  assert.equal((await bob.c.patch("/api/db/projects/A", {deletedAt: 1})).status, 200);
  assert.ok(t.app.store.get("projects", "A").deletedAt >= t0);
  assert.equal((await bob.c.patch("/api/db/projects/A", {deletedAt: null})).status, 200);
  assert.equal(t.app.store.get("projects", "A").deletedAt, null);
  // невдале створення проєкту зі схемою відкочується навіть для редактора
  assert.equal((await bob.c.post("/api/projects", {id: "C", name: "C", text: "node x unknowntype \"x\"\nedge x -> nowhere"})).status >= 400, true);
  assert.equal(t.app.store.get("projects", "C"), null);
  // кошик: 31 день — видаляється, 29 — лишається
  const day = 864e5;
  t.app.store.update("projects", "A", {deletedAt: Date.now() - 31 * day});
  t.app.store.update("projects", "B", {deletedAt: Date.now() - 29 * day});
  assert.deepEqual(t.app.backups.purgeTrash(), ["A"]);
  assert.equal(t.app.store.get("projects", "A"), null); assert.equal(t.app.store.list("projects/A/nodes").length, 0);
  assert.ok(t.app.store.get("projects", "B"));
  assert.equal((await admin.del("/api/db/projects/B")).status, 204);
  assert.equal(t.app.store.get("projects", "B"), null); assert.equal(t.app.store.list("projects/B/nodes").length, 0);
  await t.stop();
});

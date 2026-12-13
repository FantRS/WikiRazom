"use strict";
/* Агенти: MCP, змістовні дії, текст/Mermaid, dry-run, ревізії, пакети змін, пропозиції, вебхуки, присутність */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const crypto = require("crypto");
const {spawn} = require("child_process");
const path = require("path");
const {startApp, makeClient, setupAdmin, openStream} = require("./helpers");

const FLOW = `node s terminal "Старт"
node a process "Прийняти замовлення" who=Менеджер
node d decision "Є на складі?"
node b process "Зібрати" who=Склад
node c process "Замовити в постачальника"
node e terminal "Кінець"
edge s -> a
edge a -> d
edge d -> b "так"
edge d -> c "ні"
edge b -> e
edge c -> b`;

async function env() {
  const t = await startApp({WEBHOOK_ALLOW_PRIVATE: "1"});
  const admin = await setupAdmin(t);
  const tok = scope => admin.post("/api/admin/tokens", {name: "Claude " + scope, scope}).then(r => r.json.token);
  const W = await tok("write"), RO = await tok("read");
  let n = 0;
  const rpc = async (method, params, token = W) => (await t.api.post("/mcp", {jsonrpc: "2.0", id: ++n, method, params}, {token})).json;
  const call = async (name, args, token = W) => {
    const r = await rpc("tools/call", {name, arguments: args}, token);
    if (r.error) throw new Error("RPC " + r.error.message);
    const txt = r.result.content[0].text;
    let data; try { data = JSON.parse(txt); } catch (e) { data = txt; }
    return {err: r.result.isError, data, txt};
  };
  return {t, admin, W, RO, rpc, call};
}

test("MCP: рукостискання, список інструментів, відмова без токена, пакетні й службові повідомлення", async () => {
  const {t, W, rpc} = await env();
  try {
    const init = await rpc("initialize", {protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {name: "test", version: "1"}});
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "studio-schem");
    assert.ok(init.result.instructions.includes("read_diagram"));
    const odd = await rpc("initialize", {protocolVersion: "1999-01-01"});
    assert.equal(odd.result.protocolVersion, "2025-11-25", "невідома версія → найновіша підтримувана");
    const tl = await rpc("tools/list");
    for (const name of ["list_projects", "read_diagram", "edit_diagram", "write_diagram", "validate_diagram", "revert_changeset", "get_changes", "add_comment"]) assert.ok(tl.result.tools.some(x => x.name === name), name);
    assert.ok(tl.result.tools.every(x => x.inputSchema && x.inputSchema.type === "object"));
    const anon = await makeClient(t.base).post("/mcp", {jsonrpc: "2.0", id: 1, method: "ping"});
    assert.equal(anon.status, 401); assert.match(anon.headers.get("www-authenticate") || "", /Bearer/);
    assert.equal((await t.api.get("/mcp", {token: W})).status, 405);
    const note = await t.api.post("/mcp", {jsonrpc: "2.0", method: "notifications/initialized"}, {token: W});
    assert.equal(note.status, 202);
    const batch = await t.api.post("/mcp", [{jsonrpc: "2.0", id: 7, method: "ping"}, {jsonrpc: "2.0", method: "notifications/initialized"}, {jsonrpc: "2.0", id: 8, method: "nope"}], {token: W});
    assert.equal(batch.json.length, 2); assert.deepEqual(batch.json[0].result, {}); assert.equal(batch.json[1].error.code, -32601);
    const bad = await rpc("tools/call", {name: "rm_rf", arguments: {}});
    assert.equal(bad.error.code, -32602);
  } finally { await t.stop(); }
});

test("MCP: створення проєкту зі схеми, читання тексту й Mermaid, змістовні дії, перевірка якості", async () => {
  const {t, call} = await env();
  try {
    const cp = (await call("create_project", {name: "Замовлення", roles: ["Менеджер", "Склад"], text: FLOW})).data;
    assert.equal(cp.created, 6); assert.deepEqual(cp.issues, []);
    const pid = cp.id;
    assert.ok((await call("list_projects", {})).data.projects.some(p => p.id === pid && p.rev === cp.rev));
    const txt = (await call("read_diagram", {project: pid})).data;
    assert.match(txt, /rev \d+/); assert.match(txt, /node d decision "Є на складі\?"/); assert.match(txt, /edge d -> b "так"/);
    const pos = (await call("read_diagram", {project: pid, positions: true})).data;
    const ys = Object.fromEntries([...pos.matchAll(/node (\w) \w+ "[^"]*".*? at=(-?\d+),(-?\d+)/g)].map(m => [m[1], +m[3]]));
    assert.ok(ys.s < ys.a && ys.a < ys.d && ys.d < ys.e, "автовкладка: старт вище за кроки, кінець нижче");
    const mm = (await call("read_diagram", {project: pid, format: "mermaid"})).data;
    assert.match(mm, /^flowchart TD/); assert.match(mm, /d\{"Є на складі\?"\}/); assert.match(mm, /d -->\|"так"\| b/);

    // дії: крок після блока за ТЕКСТОМ, рішення з гілками, коментар
    const r = (await call("edit_diagram", {project: pid, summary: "Оплата", actions: [
      {do: "add_step", text: "Виставити рахунок", after: "Прийняти замовлення", who: "Менеджер", id: "inv"},
      {do: "add_decision", text: "Оплачено?", after: "inv", id: "paid", branches: [{label: "так", to: "d"}, {label: "ні", text: "Нагадати клієнту", id: "remind"}]},
      {do: "update", node: "Зібрати", status: "agreed", "fields.sla": "4 год"}
    ]})).data;
    assert.ok(r.ok && r.changeset); assert.deepEqual(r.created.map(x => x.id).sort(), ["inv", "paid", "remind"]);
    const g = (await t.app.store.get(`projects/${pid}/nodes`, "b"));
    assert.equal(g.status, "agreed"); assert.equal(g.fields.sla, "4 год");
    const inv = t.app.store.get(`projects/${pid}/nodes`, "inv"), a = t.app.store.get(`projects/${pid}/nodes`, "a");
    assert.ok(inv.y > a.y, "новий крок стоїть під попереднім");
    const boxes = t.app.store.list(`projects/${pid}/nodes`).map(d => d.data);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      assert.ok(!(A.x < B.x + B.w && B.x < A.x + A.w && A.y < B.y + B.h && B.y < A.y + A.h), `нові блоки не налазять: ${A.text} / ${B.text}`);
    }
    const v = (await call("validate_diagram", {project: pid})).data;
    assert.ok(v.issues.some(i => i.code === "dead_end" && i.nodes.includes("remind")), "тупик після «Нагадати клієнту» знайдено");
    // неоднозначне посилання — зрозуміла помилка
    const amb = await call("edit_diagram", {project: pid, actions: [{do: "add_step", text: "x", after: "за"}]});
    assert.ok(amb.err); assert.match(amb.data.error, /неоднозначний|не знайдено/);
    // пошук і коментар від агента
    assert.equal((await call("find_nodes", {project: pid, query: "рахунок"})).data.nodes[0].id, "inv");
    const c = (await call("add_comment", {project: pid, node: "inv", text: "Чи потрібен окремий рахунок для юросіб?"})).data;
    assert.ok(c.ok);
    const cl = (await call("list_comments", {project: pid, open_only: true})).data.comments;
    assert.equal(cl.length, 1); assert.equal(cl[0].node, "inv"); assert.match(cl[0].by, /Claude/);
    assert.ok((await call("resolve_comment", {project: pid, comment: c.id})).data.ok);
    assert.equal((await call("list_comments", {project: pid, open_only: true})).data.comments.length, 0);
  } finally { await t.stop(); }
});

test("Текст і Mermaid: merge оновлює лише згадане, replace прибирає решту, помилки з номером рядка", async () => {
  const {t, call} = await env();
  try {
    const pid = (await call("create_project", {name: "Т", text: FLOW})).data.id;
    let r = (await call("write_diagram", {project: pid, text: `node b status=done\nnode z process "Контроль якості"\nedge b -> z\nedge z -> e\ndelete edge b -> e`})).data;
    assert.ok(r.ok); assert.deepEqual(r.created.map(x => x.id), ["z"]);
    let txt = (await call("read_diagram", {project: pid})).data;
    assert.match(txt, /node b process "Зібрати" who="Склад" status=done/); assert.ok(!/edge b -> e/.test(txt)); assert.match(txt, /edge z -> e/);
    const bad = await call("write_diagram", {project: pid, text: `node q process "ok"\nedge q => b`});
    assert.ok(bad.err); assert.match(bad.data.error, /Рядок 2/);
    const badType = await call("write_diagram", {project: pid, text: `node q process "ok" color=pink`});
    assert.ok(badType.err); assert.match(badType.data.error, /Колір «pink»/);
    // Mermaid з підграфом = зона; replace
    r = (await call("write_diagram", {project: pid, mode: "replace", text: `flowchart LR\n  subgraph W["Склад"]\n    p1["Прийом"] --> p2{"Брак?"}\n  end\n  p2 -->|так| p3(["Повернення"])\n  p2 -->|ні| p4["Розміщення"]`})).data;
    assert.ok(r.ok); assert.ok(r.deleted.includes("s") && r.deleted.includes("a"));
    txt = (await call("read_diagram", {project: pid})).data;
    assert.match(txt, /zone W "Склад"/); assert.match(txt, /node p1 process "Прийом" zone=W/); assert.match(txt, /node p2 decision "Брак\?" zone=W/); assert.match(txt, /edge p2 -> p3 "так"/);
    assert.equal(t.app.store.count(`projects/${pid}/nodes`), 5);
    const mm = (await call("read_diagram", {project: pid, format: "mermaid"})).data;
    assert.match(mm, /^flowchart LR/); assert.match(mm, /subgraph W\["Склад"\]/);
  } finally { await t.stop(); }
});

test("dry-run нічого не пише; очікувана ревізія захищає від перезапису; ETag/If-Match у REST", async () => {
  const {t, W, call} = await env();
  try {
    const cp = (await call("create_project", {name: "Р", text: FLOW})).data, pid = cp.id;
    const rev0 = t.app.store.revOf(pid);
    const dry = (await call("edit_diagram", {project: pid, dry_run: true, actions: [{do: "delete", nodes: ["c"]}]})).data;
    assert.ok(dry.dryRun); assert.deepEqual(dry.deleted, ["c"]); assert.ok(dry.preview.length >= 2);
    assert.equal(t.app.store.revOf(pid), rev0, "dry-run не змінив ревізію");
    assert.ok(t.app.store.get(`projects/${pid}/nodes`, "c"));
    // людина змінила схему між читанням і записом агента
    const api = makeClient(t.base);
    await api.patch(`/api/db/projects/${pid}/nodes/a`, {text: "Прийняти заявку"}, {token: W});
    const conf = await call("edit_diagram", {project: pid, expected_rev: rev0, actions: [{do: "delete", nodes: ["c"]}]});
    assert.ok(conf.err); assert.equal(conf.data.code, "conflict"); assert.ok(conf.data.changes.some(x => x.id === "a"));
    assert.ok(t.app.store.get(`projects/${pid}/nodes`, "c"), "при конфлікті нічого не видалено");
    // REST: ETag на експорті, If-Match на batch
    const ex = await api.get(`/api/projects/${pid}/export`, {token: W});
    const etag = ex.headers.get("etag"); assert.match(etag, /^"\d+"$/);
    const ok = await api.post("/api/batch", {ops: [{op: "update", path: `projects/${pid}/nodes/b`, data: {status: "done"}}]}, {token: W, headers: {"if-match": etag}});
    assert.equal(ok.status, 200, ok.text); assert.ok(ok.json.changeset, "запис токена отримав пакет відкату");
    const stale = await api.post("/api/batch", {ops: [{op: "update", path: `projects/${pid}/nodes/b`, data: {status: "rejected"}}]}, {token: W, headers: {"if-match": etag}});
    assert.equal(stale.status, 409); assert.equal(stale.json.code, "conflict");
    const stale2 = await api.post("/api/batch", {expect: {[pid]: 1}, ops: [{op: "update", path: `projects/${pid}/nodes/b`, data: {status: "rejected"}}]}, {token: W});
    assert.equal(stale2.status, 409);
    // batch dry-run показує проблеми схеми
    const bd = await api.post("/api/batch", {dryRun: true, ops: [{op: "delete", path: `projects/${pid}/edges/${t.app.store.list(`projects/${pid}/edges`).find(d => d.data.from === "d" && d.data.to === "c").id}`}]}, {token: W});
    assert.equal(bd.status, 200); assert.ok(bd.json.dryRun); assert.ok(bd.json.issues.some(i => i.code === "decision_branches"));
    // текст через REST з ETag
    const tx = await api.get(`/api/projects/${pid}/text`, {token: W});
    assert.equal(tx.status, 200); assert.match(tx.text, /node s terminal/); assert.ok(tx.headers.get("etag"));
    const put = await api.call("PUT", `/api/projects/${pid}/text?mode=merge`, Buffer.from(`node n9 process "З REST"\nedge e -> n9`), {token: W, raw: true, headers: {"if-match": tx.headers.get("etag"), "content-type": "text/plain"}});
    assert.equal(put.status, 200, put.text); assert.deepEqual(put.json.created.map(x => x.id), ["n9"]);
    const act = await api.post(`/api/projects/${pid}/actions`, {expectRev: 3, actions: [{do: "delete", nodes: ["n9"]}]}, {token: W});
    assert.equal(act.status, 409);
  } finally { await t.stop(); }
});

test("Пакет змін агента відкочується; ручні правки після нього блокують відкат без force", async () => {
  const {t, admin, call} = await env();
  try {
    const pid = (await call("create_project", {name: "В", text: FLOW})).data.id;
    const r = (await call("edit_diagram", {project: pid, actions: [{do: "insert_between", from: "b", to: "e", text: "Відвантажити", id: "ship"}, {do: "update", node: "a", text: "Прийняти заявку"}]})).data;
    assert.ok(r.changeset);
    const list = (await call("list_changesets", {project: pid})).data.changesets;
    assert.equal(list[0].id, r.changeset); assert.equal(list[0].revertible, true); assert.match(list[0].name, /Claude/);
    // людина поправила новий блок
    await admin.patch(`/api/db/projects/${pid}/nodes/ship`, {text: "Відвантажити кур'єром"});
    const blocked = await call("revert_changeset", {project: pid, changeset: r.changeset});
    assert.ok(blocked.err); assert.equal(blocked.data.code, "conflict"); assert.ok(blocked.data.conflicts.some(c => c.id === "ship"));
    // людина відкочує через REST з force
    const rv = await admin.post(`/api/projects/${pid}/changesets/${r.changeset}/revert`, {force: true});
    assert.equal(rv.status, 200, rv.text);
    assert.equal(t.app.store.get(`projects/${pid}/nodes`, "ship"), undefined);
    assert.equal(t.app.store.get(`projects/${pid}/nodes`, "a").text, "Прийняти замовлення");
    const es = t.app.store.list(`projects/${pid}/edges`).map(d => d.data);
    assert.ok(es.some(e => e.from === "b" && e.to === "e"), "стара стрілка повернулася");
    assert.ok(!es.some(e => e.from === "ship" || e.to === "ship"), "стрілок у нікуди немає");
    assert.equal((await admin.post(`/api/projects/${pid}/changesets/${r.changeset}/revert`, {})).status, 409, "двічі не відкочується");
  } finally { await t.stop(); }
});

test("Пропозиції: агент пропонує, схема не змінюється, людина приймає або відхиляє; токен не може прийняти сам", async () => {
  const {t, admin, W, call} = await env();
  try {
    const pid = (await call("create_project", {name: "П", text: FLOW})).data.id;
    const rev = t.app.store.revOf(pid);
    const pr = (await call("edit_diagram", {project: pid, propose: true, summary: "Додати контроль якості", actions: [{do: "insert_between", from: "b", to: "e", text: "Контроль якості", id: "qc"}]})).data;
    assert.ok(pr.proposal);
    assert.equal(t.app.store.get(`projects/${pid}/nodes`, "qc"), undefined, "схема ще не змінилася");
    const open = (await call("list_proposals", {project: pid})).data.proposals;
    assert.equal(open.length, 1); assert.equal(open[0].summary, "Додати контроль якості");
    const self = await makeClient(t.base).post(`/api/projects/${pid}/proposals/${pr.proposal}/accept`, {}, {token: W});
    assert.equal(self.status, 403);
    const acc = await admin.post(`/api/projects/${pid}/proposals/${pr.proposal}/accept`, {});
    assert.equal(acc.status, 200, acc.text); assert.ok(acc.json.changeset);
    assert.equal(t.app.store.get(`projects/${pid}/nodes`, "qc").text, "Контроль якості");
    assert.ok(t.app.store.revOf(pid) > rev);
    const cs = (await call("list_changesets", {project: pid})).data.changesets[0];
    assert.match(cs.name, /Claude/); assert.equal(cs.acceptedBy.name, "Адмін");
    // друга пропозиція: людина встигла змінити блок → конфлікт, потім відхилення
    const pr2 = (await call("edit_diagram", {project: pid, propose: true, actions: [{do: "update", node: "qc", text: "ВТК"}]})).data;
    await admin.patch(`/api/db/projects/${pid}/nodes/qc`, {text: "Контроль"});
    assert.equal((await admin.post(`/api/projects/${pid}/proposals/${pr2.proposal}/accept`, {})).status, 409);
    assert.equal((await admin.post(`/api/projects/${pid}/proposals/${pr2.proposal}/reject`, {})).status, 200);
    assert.equal((await call("list_proposals", {project: pid})).data.proposals.length, 0);
    assert.equal(t.app.store.get(`projects/${pid}/nodes`, "qc").text, "Контроль");
  } finally { await t.stop(); }
});

test("Права агентів: токен лише для читання й токен з обмеженням проєктів", async () => {
  const {t, admin, RO, call} = await env();
  try {
    const pid = (await call("create_project", {name: "Відкритий", text: FLOW})).data.id;
    const other = (await call("create_project", {name: "Закритий"})).data.id;
    assert.match((await call("read_diagram", {project: pid}, RO)).data, /node s terminal/);
    const w = await call("edit_diagram", {project: pid, actions: [{do: "delete", nodes: ["c"]}]}, RO);
    assert.ok(w.err); assert.equal(w.data.code, "forbidden");
    assert.ok((await call("edit_diagram", {project: pid, dry_run: true, actions: [{do: "delete", nodes: ["c"]}]}, RO)).data.dryRun, "dry-run дозволено й для читання");
    const lim = (await admin.post("/api/admin/tokens", {name: "Обмежений", scope: "write", projects: [pid]})).json.token;
    const lp = (await call("list_projects", {}, lim)).data.projects.map(p => p.id);
    assert.deepEqual(lp, [pid]);
    const deny = await call("read_diagram", {project: other}, lim);
    assert.ok(deny.err); assert.equal(deny.data.code, "forbidden");
    const res = await call("create_project", {name: "Новий"}, RO);
    assert.ok(res.err);
  } finally { await t.stop(); }
});

test("Події для агентів: get_changes з очікуванням, вебхук з підписом, агент видно на полотні", async () => {
  const {t, admin, W, call} = await env();
  const got = [];
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", d => b += d); req.on("end", () => { got.push({h: req.headers, body: b}); res.end("ok"); }); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const pid = (await call("create_project", {name: "Події", text: FLOW})).data.id;
    const wh = await admin.post("/api/admin/webhooks", {url: `http://127.0.0.1:${srv.address().port}/hook`, events: ["diagram", "comment"], projects: [pid]});
    assert.equal(wh.status, 201, wh.text); assert.match(wh.json.secret, /^whsec_/);
    const since = t.app.store.revOf(pid);
    // довге опитування: агент чекає, людина змінює
    const waiting = call("get_changes", {project: pid, since, wait_seconds: 10});
    await new Promise(r => setTimeout(r, 150));
    await admin.patch(`/api/db/projects/${pid}/nodes/c`, {status: "discuss"});
    const ch = (await waiting).data;
    assert.ok(ch.changes.some(x => x.kind === "nodes" && x.id === "c" && x.byName === "Адмін"));
    await admin.put(`/api/db/projects/${pid}/comments/cm1`, {node: "c", text: "@Claude перевір постачальника", at: Date.now()});
    for (let i = 0; i < 40 && !got.length; i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(got.length >= 1, "вебхук надіслано");
    const body = JSON.parse(got[0].body);
    const sig = "sha256=" + crypto.createHmac("sha256", wh.json.secret).update(got[0].body).digest("hex");
    assert.equal(got[0].h["x-studio-signature"], sig, "підпис HMAC збігається");
    assert.equal(body.project.id, pid);
    assert.ok(body.changes.some(c => c.kind === "comment" && c.text.includes("перевір")));
    assert.ok(body.changes.some(c => c.kind === "diagram" && c.id === "c" && c.status === "discuss"));
    const list = await admin.get("/api/admin/webhooks");
    assert.equal(list.json.webhooks[0].last.ok, true); assert.equal(list.json.webhooks[0].secretSet, true); assert.equal(list.json.webhooks[0].secret, undefined);
    assert.equal((await admin.post(`/api/admin/webhooks/${wh.json.id}/test`, {})).json.ok, true);
    // присутність: людина в кімнаті проєкту бачить агента з підсвіченими блоками
    const s = await openStream(t.base, Object.entries(admin.jar).map(([k, v]) => `${k}=${v}`).join("; "));
    const room = "p-" + pid;
    await admin.post(`/api/stream/${s.cid}/room`, {room});
    await call("edit_diagram", {project: pid, actions: [{do: "add_step", text: "Перевірити постачальника", after: "c", id: "chk"}]});
    const ev = await s.waitFor(e => e.event === "presence" && e.data.peers.some(p => p.presence.agent));
    const ag = ev.data.peers.find(p => p.presence.agent);
    assert.match(ag.presence.name, /Claude/); assert.ok(ag.presence.hl.includes("chk")); assert.equal(typeof ag.presence.x, "number");
    const users = (await admin.get("/api/users")).json.users;
    assert.ok(users.some(u => u.agent && u.id === ag.by), "довідник знає ім'я агента");
    s.close();
    // адреса у внутрішній мережі без дозволу відхиляється
    const {Webhooks, privateIp} = require("../lib/webhooks");
    assert.ok(privateIp("10.1.2.3") && privateIp("127.0.0.1") && privateIp("::1") && privateIp("192.168.0.4") && !privateIp("8.8.8.8"));
    const w2 = new Webhooks({dir: t.dir + "/wh", store: t.app.store, auth: t.app.auth});
    await assert.rejects(w2.checkTarget("http://127.0.0.1:1/x"), /внутрішній мережі/);
    w2.close();
    assert.equal((await admin.post("/api/admin/webhooks", {url: "ftp://x"})).status, 400);
    assert.equal((await makeClient(t.base).get("/api/admin/webhooks", {token: W})).status, 403);
  } finally { srv.close(); await t.stop(); }
});

test("Міст stdio для MCP-клієнтів пересилає запити на сервер", async () => {
  const {t, W} = await env();
  try {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "scripts", "mcp-stdio.js")], {env: {...process.env, STUDIO_URL: t.base, STUDIO_TOKEN: W}});
    let out = ""; child.stdout.on("data", d => out += d);
    child.stdin.write(JSON.stringify({jsonrpc: "2.0", id: 1, method: "initialize", params: {protocolVersion: "2025-06-18"}}) + "\n");
    child.stdin.write(JSON.stringify({jsonrpc: "2.0", method: "notifications/initialized"}) + "\n");
    child.stdin.write(JSON.stringify({jsonrpc: "2.0", id: 2, method: "tools/call", params: {name: "list_projects", arguments: {}}}) + "\n");
    child.stdin.end();
    await new Promise(r => child.on("exit", r));
    const lines = out.trim().split("\n").map(l => JSON.parse(l));
    assert.equal(lines.length, 2, out);
    assert.equal(lines[0].result.serverInfo.name, "studio-schem");
    assert.ok(Array.isArray(JSON.parse(lines[1].result.content[0].text).projects));
  } finally { await t.stop(); }
});

test("Регресії рев'ю: ревізії чужих проєктів, службові колекції, типи в тексті, дублікати стрілок, Mermaid", async () => {
  const {t, admin, W, call} = await env();
  try {
    const mine = (await call("create_project", {name: "Мій", text: FLOW})).data.id;
    const secret = (await call("create_project", {name: "Секрет", text: `node s1 process "Зарплати"`})).data.id;
    const lim = (await admin.post("/api/admin/tokens", {name: "Вузький", scope: "write", projects: [mine]})).json.token;
    const api = makeClient(t.base);
    // 1) expect/If-Match на чужий проєкт — 403 без списку змін
    const leak = await api.post("/api/batch", {expect: {[secret]: 1}, ops: [{op: "update", path: `projects/${mine}/nodes/a`, data: {status: "done"}}]}, {token: lim});
    assert.equal(leak.status, 403); assert.equal(leak.json.changes, undefined);
    const leak2 = await api.put(`/api/db/projects/${secret}/nodes/zz`, {type: "process", text: "x"}, {token: lim, headers: {"if-match": '"1"'}});
    assert.equal(leak2.status, 403); assert.equal(leak2.json.changes, undefined);
    // 16) W/"rev" в If-Match для /text
    const tx = await api.get(`/api/projects/${mine}/text`, {token: W});
    const put = await api.call("PUT", `/api/projects/${mine}/text`, Buffer.from(`node a status=discuss`), {token: W, raw: true, headers: {"if-match": "W/" + tx.headers.get("etag"), "content-type": "text/plain"}});
    assert.equal(put.status, 200, put.text);
    const stale = await api.call("PUT", `/api/projects/${mine}/text`, Buffer.from(`node a status=done`), {token: W, raw: true, headers: {"if-match": tx.headers.get("etag"), "content-type": "text/plain"}});
    assert.equal(stale.status, 409); assert.ok(stale.json.changes.every(c => c.seq > +JSON.parse(tx.headers.get("etag"))), "у конфлікті лише зміни після вказаної ревізії");
    // 14) службові колекції не пишуться через API
    for (const col of ["proposals", "changesets"]) {
      assert.equal((await admin.put(`/api/db/projects/${mine}/${col}/x1`, {by: "u_x", name: "Хтось", status: "open", ops: []})).status, 403);
      assert.equal((await api.post("/api/batch", {ops: [{op: "set", path: `projects/${mine}/${col}/x2`, data: {status: "accepted"}}]}, {token: W})).status, 403);
    }
    // 4) рядки "007"/"true"/"null" переживають читання-запис без зміни типів
    await admin.patch(`/api/db/projects/${mine}/nodes/b`, {fields: {code: "007", flag: "true"}, who: "null"});
    const txt = (await call("read_diagram", {project: mine})).data;
    const w1 = (await call("write_diagram", {project: mine, text: txt, mode: "replace"})).data;
    assert.ok(w1.ok, JSON.stringify(w1)); assert.ok(!w1.updated.includes("b"), "блок без змін не оновлюється");
    const b = t.app.store.get(`projects/${mine}/nodes`, "b");
    assert.equal(b.fields.code, "007"); assert.equal(b.fields.flag, "true"); assert.equal(b.who, "null");
    // 5) дві стрілки між тими самими блоками переживають запис тексту
    await admin.put(`/api/db/projects/${mine}/edges/e2`, {from: "d", to: "b", label: "ще раз", route: "elbow"});
    const t2 = (await call("read_diagram", {project: mine})).data;
    assert.match(t2, /id=e2/);
    const w2 = (await call("write_diagram", {project: mine, text: t2, mode: "replace"})).data;
    assert.equal(w2.ops, 0, "незмінений текст нічого не змінює: " + JSON.stringify(w2));
    // 6-7) Mermaid: End як id, мітка з |
    const mm = (await call("create_project", {name: "M", text: `flowchart TD\nStart([Старт]) -->|"так|ні"| End\nEnd([Кінець])`})).data.id;
    const mn = t.app.store.get(`projects/${mm}/nodes`, "End");
    assert.equal(mn.type, "terminal"); assert.equal(mn.text, "Кінець");
    assert.equal(t.app.store.list(`projects/${mm}/edges`)[0].data.label, "так|ні");
    const back = (await call("read_diagram", {project: mm, format: "mermaid"})).data;
    const rw = (await call("write_diagram", {project: mm, text: back, mode: "replace"})).data;
    assert.equal(t.app.store.count(`projects/${mm}/nodes`), 2); assert.equal(rw.deleted.length, 0);
    // 3) зони з Mermaid зберігаються під час автовкладки нового проєкту
    const zp = (await call("create_project", {name: "Z", text: `flowchart TD\nsubgraph A["Склад"]\na1 --> a2\nend\nsubgraph B["Офіс"]\nb1 --> b2\nend\na2 --> b1`})).data.id;
    const zt = (await call("read_diagram", {project: zp})).data;
    assert.match(zt, /node a1 process "a1" zone=A/); assert.match(zt, /node b1 process "b1" zone=B/); assert.match(zt, /node b2 process "b2" zone=B/);
    // 8) блок невідомого типу не ламає читання
    await admin.put(`/api/db/projects/${mine}/nodes/weird`, {type: "image", text: "x"});
    assert.equal((await api.get(`/api/projects/${mine}/text`, {token: W})).status, 200);
    // 9) MCP: некоректні аргументи — помилка інструмента, а не HTTP 500; пакет не падає
    const bad = await call("create_project", {name: "X", roles: "abc"});
    assert.ok(bad.err);
    const batch = await t.api.post("/mcp", [{jsonrpc: "2.0", id: 1, method: "ping"}, {jsonrpc: "2.0", id: 2, method: "tools/call", params: {name: "create_project", arguments: {name: "Y", text: "node q => x"}}}], {token: W});
    assert.equal(batch.status, 200); assert.equal(batch.json.length, 2); assert.ok(batch.json[1].result.isError);
    assert.ok(!(await call("list_projects", {})).data.projects.some(p => p.name === "Y"), "невдалий create_project прибирає порожній проєкт");
    // 10) propose повертає актуальну ревізію
    const pr = (await call("edit_diagram", {project: mine, propose: true, actions: [{do: "update", node: "a", text: "Інше"}]})).data;
    assert.equal(pr.rev, t.app.store.revOf(mine));
    assert.ok((await call("edit_diagram", {project: mine, expected_rev: pr.rev, actions: [{do: "update", node: "c", status: "done"}]})).data.ok);
    // 18) довідник: вузький токен бачить лише агентів зі спільним проєктом
    const users = (await api.get("/api/users", {token: lim})).json.users;
    const other = (await admin.post("/api/admin/tokens", {name: "Чужий агент", scope: "write", projects: [secret]})).json;
    assert.ok(!(await api.get("/api/users", {token: lim})).json.users.some(u => u.name === "Чужий агент"));
    assert.ok(users.some(u => u.name === "Вузький"));
    assert.ok(other.token);
    // replace без жодного блока не стирає аркуш
    const wipe = await call("write_diagram", {project: mine, text: "# лише коментар", mode: "replace"});
    assert.ok(wipe.err); assert.ok(t.app.store.count(`projects/${mine}/nodes`) > 3);
  } finally { await t.stop(); }
});

test("Регресії рев'ю: відкат пакета з коментарем агента редактором; швидке розміщення великого тексту; зміни після перезапуску", async () => {
  const {t, admin, W, call} = await env();
  try {
    const pid = (await call("create_project", {name: "К", text: FLOW})).data.id;
    const ed = await admin.post("/api/admin/users", {login: "editor1", name: "Редактор", password: "Editor-Pass-1", role: "editor"});
    assert.equal(ed.status, 201, ed.text);
    const api = makeClient(t.base);
    const r = await api.post("/api/batch", {ops: [{op: "set", path: `projects/${pid}/comments/c1`, data: {node: "a", text: "від агента", at: Date.now()}}, {op: "update", path: `projects/${pid}/nodes/a`, data: {status: "discuss"}}]}, {token: W});
    assert.ok(r.json.changeset);
    const e1 = makeClient(t.base); await e1.post("/api/auth/login", {login: "editor1", password: "Editor-Pass-1"});
    const rv = await e1.post(`/api/projects/${pid}/changesets/${r.json.changeset}/revert`, {});
    assert.equal(rv.status, 200, rv.text);
    assert.equal(t.app.store.get(`projects/${pid}/comments`, "c1"), undefined);
    // великий текст (1500 нових блоків у зворотному порядку ланцюжка) розміщується швидко
    let txt = ""; for (let i = 1500; i > 0; i--) txt += `node x${i} process "Крок ${i}"\n`; for (let i = 1; i < 1500; i++) txt += `edge x${i} -> x${i + 1}\n`;
    txt += "edge e -> x1\n";
    const t0 = Date.now();
    const big = (await call("write_diagram", {project: pid, text: txt, dry_run: true})).data;
    assert.ok(big.dryRun && big.created.length === 1500);
    assert.ok(Date.now() - t0 < 5000, "1500 блоків розміщено за " + (Date.now() - t0) + " мс");
    // зміни, що були до перезапуску, позначаються як «truncated»: агент має перечитати схему
    const {changesSince, ringFloor} = t.app.store; void changesSince; void ringFloor;
    t.app.store.ring = []; t.app.store.ringFloor = t.app.store.seq; // так кільце виглядає одразу після старту
    const ch = (await call("get_changes", {project: pid, since: 1, wait_seconds: 5})).data;
    assert.equal(ch.truncated, true);
  } finally { await t.stop(); }
});

test("вкладка на сервері: завелика схема — layout_skipped замість зависання; читач і read-токен не запускають dagre; пакет MCP обмежено", async () => {
  const {t, admin, W, RO, rpc} = await env();
  try {
    await admin.post("/api/projects", {id: "L", name: "L"});
    const lines = [];
    for (let i = 0; i < 400; i++) lines.push(`node n${i} process "Крок ${i}"`);
    for (let i = 1; i < 400; i++) lines.push(`edge n${i - 1} -> n${i}`);
    let t0 = Date.now();
    let r = await t.api.call("PUT", "/api/projects/L/text?layout=1", lines.join("\n"), {token: W, raw: true, headers: {"content-type": "text/plain"}});
    assert.equal(r.status, 200, r.text); assert.ok(Date.now() - t0 < 3000);
    assert.ok(r.json.issues.some(i => i.code === "layout_skipped" && i.level === "warn"));
    assert.ok(t.app.store.list("projects/L/nodes").some(d => d.data.y > 0), "нові блоки все одно розставлено");
    // заплутаний граф (довгі стрілки з підписами) — теж пропуск, хоч блоків лише 250
    const hard = []; for (let i = 0; i < 250; i++) hard.push(`node h${i} decision "Крок ${i}"`);
    for (let i = 1; i < 250; i++) { hard.push(`edge h${i - 1} -> h${i} "a"`); hard.push(`edge h${(i * 7) % 250} -> h${(i * 13 + 5) % 250} "b"`); }
    await admin.post("/api/projects", {id: "H", name: "H"});
    t0 = Date.now();
    r = await rpc("tools/call", {name: "write_diagram", arguments: {project: "H", text: hard.join("\n"), layout: true, dry_run: true}}, W);
    assert.ok(Date.now() - t0 < 3000); assert.ok(r.result.structuredContent.issues.some(i => i.code === "layout_skipped"));
    // read-токен: перевірка без запису не запускає вкладку взагалі
    r = await rpc("tools/call", {name: "write_diagram", arguments: {project: "H", text: FLOW, layout: true, dry_run: true}}, RO);
    assert.equal(r.result.isError, false); assert.ok(r.result.structuredContent.issues.some(i => i.code === "layout_skipped"));
    // невелика схема від write-токена вкладається як і раніше
    r = await rpc("tools/call", {name: "write_diagram", arguments: {project: "H", text: FLOW, layout: true, dry_run: true}}, W);
    assert.ok(!r.result.structuredContent.issues.some(i => i.code === "layout_skipped"));
    // пакет: не більше 2 важких викликів, кожен виклик рахується в ліміт
    const call = (id, name, args) => ({jsonrpc: "2.0", id, method: "tools/call", params: {name, arguments: args}});
    let out = (await t.api.post("/mcp", [1, 2, 3].map(i => call(i, "write_diagram", {project: "H", text: FLOW, dry_run: true})), {token: W})).json;
    assert.deepEqual(out.map(x => !!x.error), [false, false, true]); assert.equal(out[2].error.code, -32000);
    const slow = (await admin.post("/api/admin/tokens", {name: "slow", scope: "read", rate: 3})).json.token;
    out = (await t.api.post("/mcp", [1, 2, 3, 4].map(i => call(i, "list_projects", {})), {token: slow})).json;
    assert.ok(out.some(x => x.error && x.error.code === -32000), JSON.stringify(out.map(x => x.error)));
  } finally { await t.stop(); }
});

test("Mermaid B6: псевдоніми не збігаються зі справжніми id, кирилиця, & і підграфи; makeRoom зсуває вигини", async () => {
  const {t, admin, call} = await env();
  try {
    const {parseMermaid} = require("../lib/diagram");
    // id end, x1, n-2: toMermaid дає x1 справжньому блоку, а псевдоніми x2/x3 — іншим; запис назад нічого не змінює
    const pid = (await call("create_project", {name: "Ali", text: `node end terminal "Кінець"\nnode x1 process "Крок | \\"1\\""\nnode n-2 question "Хто?"\nedge x1 -> end "так"\nedge x1 -> n-2`})).data.id;
    const mm = (await call("read_diagram", {project: pid, format: "mermaid"})).data;
    assert.match(mm, /^x1\[/m); assert.ok(!/^x1 -->.*x1$/m.test(mm), mm);
    const ids = [...mm.matchAll(/^\s*(\w+)[[({]/gm)].map(m => m[1]); assert.equal(new Set(ids).size, ids.length, "псевдоніми унікальні: " + mm);
    const rw = (await call("write_diagram", {project: pid, text: mm, mode: "replace"})).data;
    assert.ok(rw.ok, JSON.stringify(rw)); assert.equal(rw.ops, 0, "запис власного Mermaid нічого не змінює: " + JSON.stringify(rw));
    // id кирилицею: блоки отримують нові id, а стрілки — посилаються на них
    const cy = (await call("create_project", {name: "Cyr", text: `flowchart TD\n  А[Прийом] --> Б[Розміщення]`})).data.id;
    assert.equal(t.app.store.count(`projects/${cy}/nodes`), 2); assert.equal(t.app.store.count(`projects/${cy}/edges`), 1);
    // & (віяло), >…], --o, <-->, ~~~, підграф без id, {{питання}}, рядок, який не розібрано
    const r = parseMermaid(`flowchart LR\nA --> B & C --> D\nB --o E>Прапорець]\nE <--> F\nF ~~~ G\nsubgraph Склад РЦ\n  q{{"Хто погоджує?"}}\nend\nце не схема`);
    const edges = r.statements.filter(s => s.kind === "edge").map(s => `${s.from}>${s.to}:${s.attrs.arrow}`);
    assert.deepEqual(edges, ["A>B:end", "A>C:end", "B>D:end", "C>D:end", "B>E:end", "E>F:both"]);
    const node = id => r.statements.find(s => s.kind === "node" && s.id === id);
    assert.equal(node("E").attrs.text, "Прапорець"); assert.equal(node("q").attrs.type, "question");
    const z = r.statements.find(s => s.kind === "node" && s.attrs.type === "zone"); assert.equal(z.attrs.text, "Склад РЦ"); assert.equal(node("q").attrs.zone, z.id);
    assert.equal(r.skipped, 1); assert.ok(!node("це"));
    // вкладені підграфи: повторний запис того самого Mermaid не рухає зони; <--> і пунктир без наконечника переживають toMermaid → запис
    const nmm = `flowchart TD\nsubgraph Z1[Зовні]\n a[А] --> b[Б]\n subgraph Z2[Всередині]\n  c[В] --> d[Г]\n end\nend`;
    const np = (await call("create_project", {name: "Nest", text: nmm})).data.id;
    const nw = (await call("write_diagram", {project: np, text: nmm})).data; assert.equal(nw.ops, 0, "повторний запис вкладених підграфів: " + JSON.stringify(nw));
    const bp = (await call("create_project", {name: "Both", text: `node a process "A"\nnode b process "B"\nnode c process "C"\nedge a -> b arrow=both\nedge b -> c style=dashed arrow=none\nedge c -> a style=dashed`})).data.id;
    const bmm = (await call("read_diagram", {project: bp, format: "mermaid"})).data; assert.match(bmm, /^a <--> b$/m); assert.match(bmm, /^b -\.- c$/m); assert.match(bmm, /^c -\.-> a$/m);
    const dp = (await call("create_project", {name: "Dot", text: `node a process "A"\nnode b question "B"\nedge a -> b style=dotted`})).data.id;
    assert.match((await call("read_diagram", {project: dp, format: "mermaid"})).data, /^a -\.- b$/m, "пунктир без arrow — без наконечника, як на полотні");
    assert.equal((await call("write_diagram", {project: bp, text: bmm})).data.ops, 0, "toMermaid → запис: <--> і пунктир без змін");
    // розбір: без квадратичного часу на довгих текстах і рядках із пробілами
    const {parseMermaidCore} = require("../lib/mermaid-core");
    let t0 = Date.now(); parseMermaidCore("flowchart TD\n" + Array.from({length: 20000}, (_, i) => `n${i} -- крок ${i} --> n${i + 1}`).join("\n")); assert.ok(Date.now() - t0 < 3000, "20000 рядків: " + (Date.now() - t0) + " мс");
    t0 = Date.now(); parseMermaidCore("flowchart TD\n" + ("A -- " + " ".repeat(1990) + "x\n").repeat(5)); assert.ok(Date.now() - t0 < 1000, "рядки з пробілами: " + (Date.now() - t0) + " мс");
    // makeRoom: вигини стрілки між двома зсунутими блоками їдуть разом із ними
    const fp = (await call("create_project", {name: "Room", text: FLOW})).data.id;
    const ecol = `projects/${fp}/edges`, be = t.app.store.list(ecol).find(d => d.data.from === "b" && d.data.to === "e");
    const nb0 = t.app.store.get(`projects/${fp}/nodes`, "b"), wp0 = [[nb0.x - 40, nb0.y + 300], [nb0.x - 40, nb0.y + 320]];
    await admin.put(`/api/db/${ecol}/${be.id}`, {...be.data, wp: wp0});
    const ins = (await call("edit_diagram", {project: fp, actions: [{do: "insert_between", from: "s", to: "a", text: "Перевірити заявку", id: "chk"}]})).data;
    assert.ok(ins.ok, JSON.stringify(ins));
    const nb1 = t.app.store.get(`projects/${fp}/nodes`, "b"), wp1 = t.app.store.get(ecol, be.id).wp, dy = nb1.y - nb0.y;
    assert.ok(dy > 0, "блок b зсунуто"); assert.deepEqual(wp1, wp0.map(p => [p[0], p[1] + dy]));
  } finally { await t.stop(); }
});

"use strict";
/*
 * Робота агентів зі схемами: змістовні дії, текст/Mermaid, перевірка без запису (dry-run),
 * захист від перезапису (очікувана ревізія), пакети змін з відкатом, пропозиції на погодження,
 * присутність агента на полотні.
 */
const {Model, toText, parseText, toMermaid, parseMermaid, applyStatements, validate, hash, TYPES} = require("./diagram");
const {httpErr, isObj, uid, now, SEG, parsePath, projectOf, checkShape} = require("./util");

const MAX_ACTIONS = 300;
/** Ревізія з If-Match / ETag / expectRev: "5", W/"5", r5 -> "5" */
const normRev = x => String(x).trim().replace(/^W\//, "").replace(/"/g, "").replace(/^r/, "");
const conflictErr = (store, pid, expect) => {
  const r = normRev(expect);
  const e = httpErr(409, `Схему змінили після ревізії ${r}: зараз ревізія ${store.revOf(pid)}. Перечитайте схему й повторіть зміни`, "conflict");
  e.extra = {rev: store.revOf(pid), changes: store.changesSince(pid, +r || 0, 50).changes.filter(c => !c.nr)};
  return e;
};

function createAgent({store, auth, hub, applyChecked, applyTrusted}) {
  const need = (p, pid, write) => {
    if (!SEG.test(String(pid || ""))) throw httpErr(400, "Некоректний id проєкту");
    if (!auth.hasAccess(p, pid)) throw httpErr(403, "Немає доступу до проєкту " + pid);
    // write: false | true (зміна) | "propose" (пропозиція людям) | "comment"; права на запис — окремо для кожного проєкту (WikiRazom)
    if (write && !auth.canWriteProject(p, pid, write === true ? "write" : write)) throw httpErr(403, p.kind === "token" ? "Токен не дає права змінювати цю схему" : "У вас доступ лише на перегляд");
  };
  /** Перевірка очікуваної ревізії — лише для проєкту, до якого є доступ (інакше 409 розкрив би чужі зміни) */
  const checkRev = (pid, expect, p) => {
    if (expect === undefined || expect === null || expect === "") return;
    if (p) need(p, pid, false);
    if (String(store.revOf(pid)) !== normRev(expect)) throw conflictErr(store, pid, expect);
  };
  const name = p => p.kind === "token" ? String(p.name || "агент").replace(/^токен «(.*)»$/, "$1") : p.name;

  /* ---------- читання ---------- */
  function read(p, pid, {format = "text", sheet, positions} = {}) {
    need(p, pid, false);
    const m = new Model(store, pid), sh = m.sheetId(sheet);
    if (format === "mermaid") return {format, rev: m.rev(), sheet: sh, text: toMermaid(m, sh)};
    if (format === "json") {
      const nodes = Object.fromEntries(m.on(sh)), ids = new Set(Object.keys(nodes));
      return {format, rev: m.rev(), sheet: sh, project: {name: m.project.name, desc: m.project.desc || "", roles: m.roles(), sheets: m.sheets()}, nodes, edges: Object.fromEntries(m.edgesOn(sh).filter(([, e]) => ids.has(e.to)))};
    }
    return {format: "text", rev: m.rev(), sheet: sh, text: toText(m, sh, {positions: !!positions})};
  }
  const countIssues = list => { const c = {}; for (const i of list) c[i.level] = (c[i.level] || 0) + 1; return c; };
  /** Перевірка аркуша: limit (типово 100, до 1000), фільтри code і level; total і counts — по всіх знайдених проблемах */
  function check(p, pid, sheet, {limit, code, level} = {}) {
    need(p, pid, false);
    const m = new Model(store, pid), sh = m.sheetId(sheet), all = validate(m, sh);
    const codes = code ? new Set(String(code).split(",").map(x => x.trim()).filter(Boolean)) : null, levels = level ? new Set(String(level).split(",").map(x => x.trim()).filter(Boolean)) : null;
    const hit = all.filter(i => (!codes || codes.has(i.code)) && (!levels || levels.has(i.level)));
    const n = Math.max(1, Math.min(1000, Math.floor(+limit) || 100));
    return {rev: m.rev(), sheet: sh, total: all.length, counts: countIssues(all), issues: hit.slice(0, n), ...(hit.length > n ? {truncated: true, matched: hit.length} : {})};
  }

  /* ---------- змістовні дії ---------- */
  function runActions(m, actions, sheet0, opts = {}) {
    if (!Array.isArray(actions) || !actions.length) throw httpErr(400, "Очікується непорожній список actions");
    if (actions.length > MAX_ACTIONS) throw httpErr(400, `Не більше ${MAX_ACTIONS} дій за раз`);
    const zones = new Map(), log = [];
    let layoutDir = null, doLayout = false;
    actions.forEach((a, i) => {
      if (!isObj(a)) throw httpErr(400, `Дія ${i + 1}: має бути об'єктом`);
      checkShape(a); // поля блока (fields, details…) потрапляють у документ як є
      const sheet = a.sheet !== undefined ? m.sheetId(a.sheet) : sheet0;
      const R = (r, what) => m.resolve(r, sheet, what);
      const fields = x => { const o = {...x}; delete o.do; if (o.shape && !o.type) o.type = o.shape; delete o.shape; return o; };
      try {
        switch (a.do) {
          case "add_node": case "add_step": {
            const f = fields(a); const after = a.after != null ? R(a.after, "after") : null, before = a.before != null ? R(a.before, "before") : null;
            if (f.type && !TYPES.includes(f.type)) throw httpErr(400, `Тип «${f.type}» невідомий. Можливі: ${TYPES.join(", ")}`);
            const id = m.addNode(f, sheet);
            if (after) m.connect(after, id, {label: a.label});
            if (before) m.connect(id, before, {});
            if (a.zone) zones.set(id, R(a.zone, "Зона"));
            if (a.x !== undefined && a.y !== undefined) delete m.node(id).__new;
            log.push(`додано ${id}`); break;
          }
          case "insert_between": {
            const from = R(a.from, "from"), to = R(a.to, "to"), eid = m.findEdge(from, to);
            if (!eid) throw httpErr(400, "Між цими блоками немає стрілки");
            const old = m.edges.get(eid); m.edges.delete(eid);
            const f = fields(a); delete f.from; delete f.to;
            const id = m.addNode(f, sheet);
            m.connect(from, id, {label: old.label}); m.connect(id, to, {});
            if (a.x === undefined) m.makeRoom(from, id);
            if (a.zone) zones.set(id, R(a.zone, "Зона")); else { const z = m.zoneOf(from); if (z) zones.set(id, z); }
            log.push(`вставлено ${id}`); break;
          }
          case "add_decision": {
            const f = fields(a); delete f.branches; f.type = "decision";
            const after = a.after != null ? R(a.after, "after") : null;
            const id = m.addNode(f, sheet);
            if (after) m.connect(after, id, {label: a.label});
            if (a.zone) zones.set(id, R(a.zone, "Зона"));
            for (const b of Array.isArray(a.branches) ? a.branches : []) {
              if (!isObj(b)) throw httpErr(400, "Гілка рішення має бути об'єктом {label, text} або {label, to}");
              if (b.to != null) { m.connect(id, R(b.to, "Гілка to"), {label: b.label}); continue; }
              const bf = {...b}; delete bf.label; if (bf.shape && !bf.type) bf.type = bf.shape; delete bf.shape;
              const bid = m.addNode(bf, sheet); m.connect(id, bid, {label: b.label});
              if (a.zone) zones.set(bid, zones.get(id));
            }
            log.push(`додано рішення ${id}`); break;
          }
          case "connect": { const eid = m.connect(R(a.from, "from"), R(a.to, "to"), {label: a.label, style: a.style, arrow: a.arrow, route: a.route, color: a.color}); log.push(`стрілка ${eid}`); break; }
          case "disconnect": { const eid = m.findEdge(R(a.from, "from"), R(a.to, "to")); if (!eid) throw httpErr(400, "Такої стрілки немає"); m.edges.delete(eid); break; }
          case "update": { const id = R(a.node, "node"); const f = fields(a); delete f.node; m.setFields(id, f); if (a.zone) { zones.set(id, R(a.zone, "Зона")); m.node(id).__new = true; } break; }
          case "delete": { for (const r of [].concat(a.nodes || a.node || [])) m.removeNode(R(r, "delete")); break; }
          case "move_to_zone": { const z = R(a.zone, "Зона"); if (m.node(z).type !== "zone") throw httpErr(400, "Це не зона"); for (const r of [].concat(a.nodes || a.node || [])) { const id = R(r); if (m.zoneOf(id) !== z) { m.node(id).__new = true; zones.set(id, z); } } break; }
          case "add_zone": {
            const f = fields(a); delete f.nodes; f.type = "zone"; const z = m.addNode(f, sheet);
            const members = [].concat(a.nodes || []).map(r => R(r));
            const placed = members.filter(id => !m.node(id).__new);
            if (a.x !== undefined && a.y !== undefined) delete m.node(z).__new;
            else if (placed.length) { // зона обгортає наявні блоки там, де вони стоять
              const bs = placed.map(id => m.box(id)), x1 = Math.min(...bs.map(b => b.x)), y1 = Math.min(...bs.map(b => b.y)), x2 = Math.max(...bs.map(b => b.x + b.w)), y2 = Math.max(...bs.map(b => b.y + b.h));
              Object.assign(m.node(z), {x: Math.round((x1 - 36) / 8) * 8, y: Math.round((y1 - 64) / 8) * 8, w: Math.max(320, Math.round((x2 - x1 + 72) / 8) * 8), h: Math.max(160, Math.round((y2 - y1 + 100) / 8) * 8)});
              delete m.node(z).__new;
            }
            for (const id of members) if (m.node(id).__new) zones.set(id, z);
            log.push(`зона ${z}`); break;
          }
          case "layout": doLayout = true; layoutDir = a.dir || null; break;
          case "text": case "write_text": {
            const fmt = a.format === "mermaid" || /^\s*(flowchart|graph)\s/i.test(a.text || "") ? "mermaid" : "text";
            const parsed = fmt === "mermaid" ? parseMermaid(a.text) : {statements: parseText(a.text)};
            const z = applyStatements(m, parsed.statements, sheet, {mode: a.mode === "replace" ? "replace" : "merge"});
            for (const [k, v] of z) zones.set(k, v);
            if (a.layout || (m.on(sheet).length && m.on(sheet).every(([, n]) => n.__new))) { doLayout = true; layoutDir = layoutDir || parsed.dir || null; }
            break;
          }
          default: throw httpErr(400, `невідома дія «${a.do}». Можливі: add_step, add_decision, insert_between, connect, disconnect, update, delete, move_to_zone, add_zone, layout, text`);
        }
      } catch (e) { if (e.status) e.message = `Дія ${i + 1} (${a.do}): ${e.message}`; throw e; }
    });
    const sheets = new Set([sheet0, ...[...m.touched].map(id => m.node(id) ? (m.node(id).sheet || "") : null).filter(x => x !== null)]);
    // перевірка без запису від того, хто не може писати (читач, токен read), вкладку не запускає: це лише попередній перегляд, а dagre дорогий
    if (doLayout && opts.noLayout) m.layoutSkipped = "readonly";
    else if (doLayout) for (const s of sheets) m.layout(s, layoutDir, zones);
    m.placeNew(zones);
    return {log, sheets: [...sheets]};
  }

  /** Спільна частина: з моделі — в операції, перевірка, dry-run/пропозиція/запис з пакетом відкату */
  function finish(p, m, {dryRun, propose, summary, sheets, via}) {
    const {ops, sum} = m.diff();
    const all = [].concat(...sheets.map(s => validate(m, s).map(i => ({...i, sheet: s}))));
    // у відповідь — лише проблеми, що стосуються зміненого (блоки й кінці змінених стрілок), і загальні для аркуша; не більше 50.
    // Інакше правка одного поля на великій схемі повертала б сотні КБ давно відомих зауважень
    const rel = new Set([...sum.created, ...sum.updated, ...sum.deleted]);
    for (const o of ops) {
      const pp = parsePath(o.path); if (!pp || !/\/edges$/.test(pp.col)) continue;
      for (const e of [m.edges.get(pp.id), m.orig.edges.get(pp.id)]) if (e) { rel.add(e.from); rel.add(e.to); }
    }
    const mine = all.filter(i => !(i.nodes || []).length || i.nodes.some(id => rel.has(id)));
    const issues = mine.slice(0, 50);
    if (m.layoutSkipped) issues.push({level: "warn", code: "layout_skipped", message: m.layoutSkipped === "readonly" ? "Перевпорядкування не виконувалось: перевірка без права запису" : "Схема завелика для автоматичного перевпорядкування на сервері: нові блоки розставлено поруч із сусідами. Перевпорядкуйте аркуш у редакторі", nodes: []});
    const created = sum.created.map(id => ({id, type: m.node(id).type, text: String(m.node(id).text || "").slice(0, 80)}));
    const base = {rev: store.revOf(m.pid), created, updated: sum.updated, deleted: sum.deleted, edges: {created: sum.edgesCreated, updated: sum.edgesUpdated, deleted: sum.edgesDeleted}, ops: ops.length, issues, issueCounts: countIssues(all), ...(mine.length < all.length || mine.length > 50 ? {issuesTruncated: true, issuesHint: "Показано лише проблеми змінених блоків (до 50): усі — запустіть validate_diagram"} : {})};
    if (dryRun) return {ok: true, dryRun: true, ...base, preview: ops.length <= 400 ? ops : undefined};
    if (!ops.length) return {ok: true, ...base, note: "Змін немає"};
    if (propose) { const proposal = saveProposal(p, m.pid, ops, summary || describe(sum)); return {ok: true, ...base, rev: store.revOf(m.pid), proposal}; }
    const cs = applyWithChangeset(p, m.pid, ops, summary || describe(sum), via);
    return {ok: true, ...base, rev: store.revOf(m.pid), changeset: cs};
  }
  const describe = s => [s.created.length && `+${s.created.length} блоків`, s.updated.length && `змінено ${s.updated.length}`, s.deleted.length && `видалено ${s.deleted.length}`, (s.edgesCreated + s.edgesUpdated + s.edgesDeleted) && `стрілок: +${s.edgesCreated}/~${s.edgesUpdated}/−${s.edgesDeleted}`].filter(Boolean).join(", ") || "без змін";

  const busy = new Set(); // одна зміна агента за раз на принципала
  function edit(p, pid, {actions, sheet, dryRun, expectRev, propose, summary} = {}) {
    need(p, pid, dryRun ? false : propose ? "propose" : true);
    checkRev(pid, expectRev, p);
    const key = p.kind + ":" + p.id;
    if (busy.has(key)) throw httpErr(429, "Попередня зміна ще виконується", "busy");
    busy.add(key);
    try {
      const ro = p.role === "viewer" || p.scope === "read";
      const m = new Model(store, pid), sh = m.sheetId(sheet);
      const {sheets} = runActions(m, actions, sh, {noLayout: !!dryRun && ro});
      return finish(p, m, {dryRun, propose, summary, sheets, via: "actions"});
    } finally { busy.delete(key); }
  }
  function writeText(p, pid, {text, format, mode, sheet, dryRun, expectRev, propose, summary, layout} = {}) {
    if (typeof text !== "string" || !text.trim()) throw httpErr(400, "Порожній текст схеми");
    if (text.length > 2e6) throw httpErr(413, "Текст схеми завеликий");
    return edit(p, pid, {actions: [{do: "text", text, format, mode, layout}], sheet, dryRun, expectRev, propose, summary});
  }

  /* ---------- пакети змін (відкат) ---------- */
  function applyWithChangeset(p, pid, ops, summary, via, skipMissing) {
    let entries = [], size = 0, count = 0; const touched = [];
    for (const o of ops) {
      const pp = parsePath(o.path); if (!pp || !pp.id) continue;
      if (projectOf(pp.col, pp.id) !== pid || !/\/(nodes|edges|comments)$/.test(pp.col)) continue;
      count++;
      if (/\/nodes$/.test(pp.col) && o.op !== "delete" && touched.length < 40) touched.push(pp.id);
      if (!entries) continue;
      const before = store.get(pp.col, pp.id) ?? null;
      // розмір пакета рахуємо по ходу: завеликий для відкату пакет не збирає «до» для всіх документів (імпорт 10 000 блоків)
      size += 60 + pp.col.length + pp.id.length + (before ? JSON.stringify(before).length : 4);
      if (size > 480 * 1024) { entries = null; continue; }
      entries.push({col: pp.col, id: pp.id, before});
    }
    applyChecked(p, ops, skipMissing);
    const csid = uid("cs_", 5);
    if (entries) for (const e of entries) e.after = hash(store.get(e.col, e.id));
    let doc = {by: p.id, name: name(p), kind: p.kind, at: now(), summary: String(summary || "").slice(0, 300), via: via || "api", count, entries};
    if (!entries || Buffer.byteLength(JSON.stringify(doc)) > 480 * 1024) doc = {...doc, entries: null, big: true};
    store.set(`projects/${pid}/changesets`, csid, doc, {by: p.id});
    trimChangesets(pid);
    if (p.kind === "token") hub.agentActivity(pid, p, touched.slice(0, 40), sheetOf(pid, touched[0]));
    return csid;
  }
  const sheetOf = (pid, id) => { const n = id && store.get(`projects/${pid}/nodes`, id); return n ? n.sheet || "" : ""; };
  function trimChangesets(pid) {
    const col = `projects/${pid}/changesets`;
    if (store.count(col) <= 220) return;
    const old = store.list(col).sort((a, b) => a.data.at - b.data.at).slice(0, store.count(col) - 200);
    store.applyOps(old.map(d => ({op: "delete", col, id: d.id})), {by: "system"});
  }
  function listChangesets(p, pid, limit = 50) {
    need(p, pid, false);
    return store.list(`projects/${pid}/changesets`).map(d => ({id: d.id, by: d.data.by, name: d.data.name, kind: d.data.kind, at: d.data.at, summary: d.data.summary, count: d.data.count, revertible: !!d.data.entries && !d.data.reverted, reverted: d.data.reverted || null, acceptedBy: d.data.acceptedBy || null})).sort((a, b) => b.at - a.at).slice(0, limit);
  }
  function revert(p, pid, csid, {force} = {}) {
    need(p, pid, true);
    const col = `projects/${pid}/changesets`, cs = store.get(col, csid);
    if (!cs) throw httpErr(404, "Пакет змін не знайдено");
    if (cs.reverted) throw httpErr(409, "Цей пакет уже відкочено");
    if (!cs.entries) throw httpErr(409, "Пакет завеликий для автоматичного відкату. Скористайтеся версіями проєкту");
    const conflicts = cs.entries.filter(e => hash(store.get(e.col, e.id)) !== e.after).map(e => ({col: e.col.split("/").pop(), id: e.id}));
    if (conflicts.length && !force) { const e = httpErr(409, `Після цього пакета ${conflicts.length} елемент(и) змінили вручну. Відкат перезапише ці правки: повторіть з force=true, якщо так і треба`, "conflict"); e.extra = {conflicts}; throw e; }
    const REV = new RegExp(`^projects/${pid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(nodes|edges|comments)$`);
    const ops = cs.entries.filter(e => REV.test(e.col)).map(e => e.before == null ? {op: "delete", path: `${e.col}/${e.id}`} : {op: "set", path: `${e.col}/${e.id}`, data: e.before});
    // стрілки, що вказують на блоки, яких після відкату не буде, теж прибираємо
    const gone = new Set(cs.entries.filter(e => /\/nodes$/.test(e.col) && e.before == null).map(e => e.id));
    if (gone.size) for (const d of store.list(`projects/${pid}/edges`)) if ((gone.has(d.data.from) || gone.has(d.data.to)) && !ops.some(o => o.path.endsWith("/edges/" + d.id))) ops.push({op: "delete", path: `projects/${pid}/edges/${d.id}`});
    // стрілки, які відкат повернув би до блоків, видалених уже після пакета: без force — конфлікт, з force — пропускаються
    const nodeOp = new Map(ops.filter(o => o.path.startsWith(`projects/${pid}/nodes/`)).map(o => [o.path.slice(`projects/${pid}/nodes/`.length), o.op !== "delete"]));
    const alive = id => typeof id === "string" && (nodeOp.has(id) ? nodeOp.get(id) : !!store.get(`projects/${pid}/nodes`, id));
    const dangling = ops.filter(o => o.op === "set" && o.path.startsWith(`projects/${pid}/edges/`) && !(isObj(o.data) && alive(o.data.from) && alive(o.data.to)));
    if (dangling.length && !force) { const e = httpErr(409, `${dangling.length} стрілок ведуть до видалених блоків: повторіть з force=true, щоб відкотити без них`, "conflict"); e.extra = {conflicts: dangling.map(o => ({col: "edges", id: o.path.split("/").pop()}))}; throw e; }
    const skipped = dangling.map(o => ({col: "edges", id: o.path.split("/").pop()}));
    if (dangling.length) { const dd = new Set(dangling); for (let i = ops.length - 1; i >= 0; i--) if (dd.has(ops[i])) ops.splice(i, 1); }
    // права перевірено вище (need); пакет створив сам сервер, тож коментарі агента теж можна прибрати
    applyTrusted(p, ops);
    store.update(col, csid, {reverted: {at: now(), by: p.id, name: name(p)}}, {by: p.id});
    return {ok: true, reverted: csid, ops: ops.length, rev: store.revOf(pid), overwritten: conflicts, ...(skipped.length ? {skipped} : {})};
  }

  /* ---------- пропозиції ---------- */
  function saveProposal(p, pid, ops, summary) {
    const base = {};
    for (const o of ops) { const pp = parsePath(o.path); if (pp && pp.id) base[pp.col.split("/").pop() + "/" + pp.id] = hash(store.get(pp.col, pp.id)); }
    const doc = {by: p.id, name: name(p), at: now(), summary: String(summary || "").slice(0, 300), status: "open", rev: store.revOf(pid), ops, base};
    if (Buffer.byteLength(JSON.stringify(doc)) > 500 * 1024) throw httpErr(413, "Пропозиція завелика (понад 500 КБ): розбийте її на частини");
    const id = uid("pr_", 5);
    store.set(`projects/${pid}/proposals`, id, doc, {by: p.id});
    if (p.kind === "token") hub.agentActivity(pid, p, [], "", "пропонує зміни");
    return id;
  }
  function listProposals(p, pid, {all} = {}) {
    need(p, pid, false);
    return store.list(`projects/${pid}/proposals`).map(d => ({id: d.id, by: d.data.by, name: d.data.name, at: d.data.at, summary: d.data.summary, status: d.data.status, ops: (d.data.ops || []).length, decidedBy: d.data.decidedBy || null, changeset: d.data.changeset || null})).filter(x => all || x.status === "open").sort((a, b) => b.at - a.at);
  }
  function decide(p, pid, prid, accept, {force} = {}) {
    need(p, pid, true);
    const col = `projects/${pid}/proposals`, pr = store.get(col, prid);
    if (!pr) throw httpErr(404, "Пропозицію не знайдено");
    if (pr.status !== "open") throw httpErr(409, "Пропозицію вже розглянуто");
    if (pr.by === p.id && p.kind === "token") throw httpErr(403, "Агент не може сам прийняти власну пропозицію");
    if (!accept) { store.update(col, prid, {status: "rejected", decidedBy: {id: p.id, name: name(p), at: now()}}, {by: p.id}); return {ok: true, status: "rejected"}; }
    const conflicts = Object.entries(pr.base || {}).filter(([k, h]) => { const [c, id] = k.split("/"); return hash(store.get(`projects/${pid}/${c}`, id)) !== h; }).map(([k]) => k);
    if (conflicts.length && !force) { const e = httpErr(409, `Поки пропозиція чекала, ${conflicts.length} елемент(и) змінилися. Прийняти все одно (force) чи попросити агента оновити пропозицію?`, "conflict"); e.extra = {conflicts}; throw e; }
    const ops = (pr.ops || []).filter(o => { const pp = parsePath(o.path); return pp && pp.id && projectOf(pp.col, pp.id) === pid && /\/(nodes|edges)$/.test(pp.col); });
    // «update» документа, якого вже немає, пропускаємо: людина могла його видалити
    const live = ops.filter(o => o.op !== "update" || store.get(parsePath(o.path).col, parsePath(o.path).id));
    // стрілки пропозиції до блоків, яких уже немає: без force — конфлікт, з force — такі стрілки пропускаються
    const nodeAlive = id => live.some(o => o.path === `projects/${pid}/nodes/${id}` && o.op !== "delete") || (!!store.get(`projects/${pid}/nodes`, id) && !live.some(o => o.path === `projects/${pid}/nodes/${id}` && o.op === "delete"));
    const dangling = live.filter(o => /\/edges\/[^/]+$/.test(o.path) && o.op === "set" && isObj(o.data) && !(nodeAlive(o.data.from) && nodeAlive(o.data.to)));
    if (dangling.length && !force) { const e = httpErr(409, `Блоки, до яких ведуть ${dangling.length} стрілк(и) пропозиції, уже видалили. Прийняти без цих стрілок (force)?`, "conflict"); e.extra = {conflicts: dangling.map(o => o.path.split("/").slice(-2).join("/"))}; throw e; }
    const csid = applyWithChangeset(p, pid, live, `${pr.summary} (пропозиція ${pr.name})`, "proposal", !!force);
    store.update(`projects/${pid}/changesets`, csid, {name: pr.name, by: pr.by, kind: "token", acceptedBy: {id: p.id, name: name(p)}}, {by: p.id});
    store.update(col, prid, {status: "accepted", decidedBy: {id: p.id, name: name(p), at: now()}, changeset: csid}, {by: p.id});
    const hl = live.map(o => parsePath(o.path)).filter(x => /\/nodes$/.test(x.col)).map(x => x.id).slice(0, 40);
    hub.agentActivity(pid, {kind: "token", id: pr.by, name: pr.name}, hl, sheetOf(pid, hl[0]));
    return {ok: true, status: "accepted", changeset: csid, rev: store.revOf(pid)};
  }

  /* ---------- коментарі й пошук ---------- */
  function comments(p, pid, {open} = {}) {
    need(p, pid, false);
    const nodes = new Map(store.list(`projects/${pid}/nodes`).map(d => [d.id, d.data]));
    const dir = new Map(auth.directory().map(u => [u.id, u.name]));
    return store.list(`projects/${pid}/comments`).map(d => ({id: d.id, node: d.data.node || null, nodeText: nodes.has(d.data.node) ? String(nodes.get(d.data.node).text || "").slice(0, 80) : null, text: d.data.text, by: dir.get(d.data.by) || d.data.by || null, at: d.data.at, resolved: !!d.data.resolved, replyTo: d.data.replyTo || null}))
      .filter(c => !open || !c.resolved).sort((a, b) => (a.at || 0) - (b.at || 0));
  }
  function addComment(p, pid, {node, text, replyTo, resolve} = {}) {
    need(p, pid, "comment");
    if (resolve) { const c = store.get(`projects/${pid}/comments`, resolve); if (!c) throw httpErr(404, "Коментар не знайдено"); applyChecked(p, [{op: "update", path: `projects/${pid}/comments/${resolve}`, data: {resolved: true}}]); return {ok: true, resolved: resolve}; }
    if (!text || typeof text !== "string") throw httpErr(400, "Потрібен текст коментаря");
    let nid = null;
    if (node) { const m = new Model(store, pid); nid = m.nodes.has(node) ? node : m.resolve(node, m.node(node) ? m.node(node).sheet || "" : "", "Блок"); }
    else if (replyTo) { const c = store.get(`projects/${pid}/comments`, replyTo); if (!c) throw httpErr(404, "Коментар для відповіді не знайдено"); nid = c.node || null; }
    const id = uid("c", 5);
    applyChecked(p, [{op: "set", path: `projects/${pid}/comments/${id}`, data: {node: nid, text: text.slice(0, 5000), at: now(), resolved: false, ...(replyTo ? {replyTo} : {})}}]);
    if (p.kind === "token" && nid) hub.agentActivity(pid, p, [nid], sheetOf(pid, nid), "коментує");
    return {ok: true, id, node: nid};
  }
  function find(p, pid, query) {
    need(p, pid, false);
    const qq = String(query || "").toLowerCase().trim(); if (!qq) throw httpErr(400, "Порожній запит");
    return store.list(`projects/${pid}/nodes`).filter(d => [d.data.text, d.data.who, d.data.details, d.id].some(v => String(v || "").toLowerCase().includes(qq))).slice(0, 50).map(d => ({id: d.id, type: d.data.type, text: String(d.data.text || "").slice(0, 120), who: d.data.who || null, status: d.data.status || null, sheet: d.data.sheet || ""}));
  }
  function changes(p, pid, since, limit) {
    need(p, pid, false);
    const r = store.changesSince(pid, +since || 0, Math.min(1000, +limit || 300));
    const dir = new Map(auth.directory().map(u => [u.id, u.name]));
    return {rev: store.revOf(pid), seq: r.seq, truncated: r.truncated, more: r.more, changes: r.changes.filter(c => c.by !== "system" && !c.nr).map(c => ({seq: c.seq, kind: c.col === "projects" ? "project" : c.col.split("/").pop(), id: c.id, op: c.op === "del" ? "delete" : "set", by: c.by, byName: dir.get(c.by) || null, at: c.at}))};
  }

  /** Довге опитування: не більше 2 одночасних на принципала й проєкт (решта відповідає одразу); signal — обрив з'єднання клієнта.
      Ключ — з проєктом: агент, що стежить одним токеном за кількома проєктами, не повинен отримувати миттєві порожні відповіді (і крутитись у циклі) */
  const waiting = new Map();
  async function waitChange(pid, since, ms, signal, p) {
    const key = p ? p.kind + ":" + p.id + "|" + (pid || "") : null, n = key ? waiting.get(key) || 0 : 0;
    if (key && n >= 2) return false;
    if (key) waiting.set(key, n + 1);
    try { return await store.waitChange(pid, since, ms, signal); }
    finally { if (key) { const k = waiting.get(key) - 1; if (k > 0) waiting.set(key, k); else waiting.delete(key); } }
  }
  return {normRev, waitChange, read, check, edit, writeText, listChangesets, revert, listProposals, decide, comments, addComment, find, changes, need, checkRev, conflictErr, applyWithChangeset};
}

module.exports = {createAgent};

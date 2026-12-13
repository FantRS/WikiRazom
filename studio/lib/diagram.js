"use strict";
/*
 * Схема як модель у пам'яті сервера: читання з бази, змістовні зміни, розміщення нових блоків,
 * автовкладка (dagre), текстовий формат і Mermaid, перевірка якості, обчислення різниці для запису.
 */
const path = require("path");
const crypto = require("crypto");
const {isObj, clone, httpErr, SEG} = require("./util");
const {parseMermaidCore} = require("./mermaid-core");

const SHAPES = {
  process: {w: 220, h: 84, color: "default"}, decision: {w: 210, h: 132, color: "blue"}, terminal: {w: 200, h: 60, color: "ink"},
  io: {w: 220, h: 84, color: "teal"}, system: {w: 200, h: 100, color: "violet"}, question: {w: 260, h: 96, color: "amber"},
  note: {w: 240, h: 100, color: "grey"}, text: {w: 260, h: 48, color: "default"}, zone: {w: 640, h: 420, color: "grey"}
};
const TYPES = Object.keys(SHAPES);
const COLORS = ["default", "blue", "teal", "green", "amber", "red", "violet", "grey", "ink"];
const STATUSES = ["", "discuss", "agreed", "done", "rejected"];
const ICONS = ["i_wh", "i_store", "i_truck", "i_doc", "i_money", "i_cart", "i_clock", "i_alert", "i_person", "i_db", "i_check"];
const FLOW = new Set(["process", "decision", "terminal", "io", "system", "question"]);
const GAP_Y = 64, GAP_X = 56;

let dagre = null;
function getDagre() {
  if (dagre === null) { try { dagre = require(path.join(__dirname, "..", "public", "vendor", "dagre.min.js")); } catch (e) { dagre = false; } }
  return dagre || null;
}

const snap = v => Math.round(v / 8) * 8;
const hash = d => d === undefined ? "-" : crypto.createHash("sha1").update(JSON.stringify(d)).digest("base64").slice(0, 16);
const newId = p => p + crypto.randomBytes(4).toString("hex");
/** Оцінка висоти під текст (клієнт домальовує точно; тут — щоб блоки не налазили) */
function estH(n) {
  const s = SHAPES[n.type] || SHAPES.process;
  if (n.type === "zone") return n.h || s.h;
  const w = Math.max(60, (n.w || s.w) - (n.type === "decision" ? 90 : 28));
  const perLine = Math.max(6, Math.floor(w / 8.2));
  const lines = String(n.text || "").split("\n").reduce((a, l) => a + Math.max(1, Math.ceil(l.length / perLine)), 0);
  const need = lines * 20 + (n.type === "decision" ? 70 : 34) + (n.who ? 22 : 0);
  return Math.max(n.h || s.h, snap(need));
}
const labelW = s => Math.min(210, String(s || "").length * 7.2 + 20);

/** Оцінка вартості dagre: блоки + «фіктивні» вузли довгих стрілок (ранги за найдовшим шляхом після прибирання циклів).
    Ліміти: LAYOUT_MAX_NODES / LAYOUT_MAX_EDGES / LAYOUT_MAX_COST (≈ до 1–2 с роботи dagre) */
const LAYOUT_LIMITS = {nodes: +process.env.LAYOUT_MAX_NODES || 300, edges: +process.env.LAYOUT_MAX_EDGES || 600, cost: +process.env.LAYOUT_MAX_COST || 5000};
function layoutCost(ids, edges) {
  const out = new Map(ids.map(i => [i, []]));
  for (const e of edges) out.get(e.from).push(e.to);
  const st = new Map(), order = [], back = new Set();
  for (const s of ids) {
    if (st.has(s)) continue;
    const stack = [[s, 0]]; st.set(s, 1);
    while (stack.length) {
      const top = stack[stack.length - 1], nb = out.get(top[0]);
      if (top[1] < nb.length) { const t = nb[top[1]++]; if (!st.has(t)) { st.set(t, 1); stack.push([t, 0]); } else if (st.get(t) === 1) back.add(top[0] + "\0" + t); }
      else { st.set(top[0], 2); order.push(top[0]); stack.pop(); }
    }
  }
  const rank = new Map(); order.reverse(); for (const v of order) rank.set(v, 0);
  for (const v of order) for (const t of out.get(v)) if (!back.has(v + "\0" + t) && rank.get(t) < rank.get(v) + 1) rank.set(t, rank.get(v) + 1);
  let cost = ids.length; for (const e of edges) cost += 2 * Math.abs(rank.get(e.to) - rank.get(e.from));
  return cost;
}
function layoutTooBig(N, allEdges) {
  const ids = [...N.keys()], edges = [...allEdges.values()].filter(e => N.has(e.from) && N.has(e.to) && e.from !== e.to);
  return ids.length > LAYOUT_LIMITS.nodes || edges.length > LAYOUT_LIMITS.edges || layoutCost(ids, edges) > LAYOUT_LIMITS.cost;
}

class Model {
  constructor(store, pid) {
    this.store = store; this.pid = pid;
    this.project = store.get("projects", pid);
    if (!this.project || this.project.deletedAt) throw httpErr(404, "Проєкт не знайдено: " + pid);
    this.orig = {nodes: new Map(), edges: new Map()};
    this.nodes = new Map(); this.edges = new Map();
    for (const k of ["nodes", "edges"]) for (const d of store.list(`projects/${pid}/${k}`)) { this.orig[k].set(d.id, d.data); this[k].set(d.id, clone(d.data)); }
    this.touched = new Set();
    this.created = [];
    this.notes = [];
  }
  rev() { return this.store.revOf(this.pid); }
  sheets() {
    const p = this.project, out = [{id: "", name: p.mainName || "Основний"}];
    const m = isObj(p.sheetsM) ? Object.entries(p.sheetsM).filter(([, v]) => isObj(v)).sort((a, b) => (a[1].ord || 0) - (b[1].ord || 0)).map(([id, v]) => ({id, name: v.name || id})) : (Array.isArray(p.sheets) ? p.sheets.filter(s => s && s.id).map(s => ({id: s.id, name: s.name || s.id})) : []);
    return out.concat(m);
  }
  sheetId(ref) {
    if (ref == null || ref === "" || ref === "main") return "";
    const s = this.sheets().find(x => x.id === ref || x.name.toLowerCase() === String(ref).toLowerCase());
    if (!s) throw httpErr(400, `Аркуш «${ref}» не знайдено. Є: ${this.sheets().map(x => x.name + (x.id ? ` (${x.id})` : "")).join(", ")}`);
    return s.id;
  }
  roles() {
    const p = this.project;
    if (isObj(p.rolesM)) return Object.values(p.rolesM).filter(isObj).map(r => r.name).filter(Boolean);
    return Array.isArray(p.roles) ? p.roles.map(r => r && r.name).filter(Boolean) : [];
  }
  on(sheet) { return [...this.nodes].filter(([, n]) => (n.sheet || "") === sheet); }
  edgesOn(sheet) { return [...this.edges].filter(([, e]) => { const a = this.nodes.get(e.from); return a && (a.sheet || "") === sheet; }); }
  /** Знайти блок за id або за точним текстом (без урахування регістру) */
  resolve(ref, sheet, what = "Блок") {
    if (ref == null || ref === "") throw httpErr(400, what + ": не вказано");
    ref = String(ref);
    if (this.nodes.has(ref)) return ref;
    const t = ref.trim().toLowerCase().replace(/\s+/g, " "), on = this.on(sheet);
    const hits = on.filter(([, n]) => String(n.text || "").trim().toLowerCase().replace(/\s+/g, " ") === t);
    if (hits.length === 1) return hits[0][0];
    const part = hits.length ? hits : on.filter(([, n]) => String(n.text || "").toLowerCase().includes(t));
    if (part.length === 1) return part[0][0];
    if (!part.length) throw httpErr(400, `${what} «${ref}» не знайдено на аркуші`);
    throw httpErr(400, `${what} «${ref}» неоднозначний: ${part.slice(0, 6).map(([id, n]) => `${id} «${String(n.text).slice(0, 40)}»`).join(", ")}. Вкажіть id`);
  }
  node(id) { return this.nodes.get(id); }
  /** Зони аркуша (кеш на модель: zoneOf для кожного блока інакше перебирав би всі блоки — O(N²) на read_diagram).
      Скидається, коли блоки додаються/видаляються або змінюють тип; координати зон беруться наживо з тих самих об'єктів */
  zonesOn(sheet) {
    if (!this._zc) this._zc = new Map();
    let zs = this._zc.get(sheet);
    if (!zs) { zs = []; for (const [zid, z] of this.nodes) if (z.type === "zone" && (z.sheet || "") === sheet) zs.push([zid, z]); this._zc.set(sheet, zs); }
    return zs;
  }
  resetZones() { this._zc = null; }
  box(id) { const n = this.nodes.get(id); return n && {x: n.x || 0, y: n.y || 0, w: n.w || (SHAPES[n.type] || SHAPES.process).w, h: estH(n)}; }
  zoneOf(id) {
    const n = this.nodes.get(id); if (!n || n.type === "zone") return null;
    const b = this.box(id), cx = b.x + b.w / 2, cy = b.y + b.h / 2; let best = null;
    for (const [zid, z] of this.zonesOn(n.sheet || "")) if (cx > z.x && cx < z.x + z.w && cy > z.y && cy < z.y + z.h && (!best || z.w * z.h < best[1].w * best[1].h)) best = [zid, z];
    return best ? best[0] : null;
  }
  /** Напрям схеми аркуша: переважання вертикальних чи горизонтальних з'єднань */
  dir(sheet) {
    let v = 0, h = 0;
    for (const [, e] of this.edgesOn(sheet)) { const a = this.box(e.from), b = this.box(e.to); if (!a || !b) continue; const dx = Math.abs(b.x + b.w / 2 - a.x - a.w / 2), dy = Math.abs(b.y + b.h / 2 - a.y - a.h / 2); if (dy >= dx) v++; else h++; }
    return h > v ? "LR" : "TB";
  }

  /* ---------- зміни ---------- */
  addNode(d, sheet) {
    const type = TYPES.includes(d.type) ? d.type : "process";
    let id = d.id != null ? String(d.id) : newId("ai_");
    if (!SEG.test(id)) throw httpErr(400, "Некоректний id блока: " + id);
    if (this.nodes.has(id)) throw httpErr(400, "Блок з id " + id + " уже існує");
    const s = SHAPES[type];
    const n = {type, text: String(d.text ?? "").slice(0, 20000), x: 0, y: 0, w: s.w, h: s.h};
    if (s.color !== "default") n.color = s.color;
    if (sheet) n.sheet = sheet;
    this.nodes.set(id, n); this._zc = null;
    this.setFields(id, d);
    n.__new = true;
    this.touched.add(id); this.created.push(id);
    return id;
  }
  setFields(id, d) {
    const n = this.nodes.get(id);
    for (const [k, v] of Object.entries(d)) {
      if (["id", "do", "after", "before", "zone", "label", "sheet", "node", "shape", "into"].includes(k)) continue;
      if (v === null) { if (!["type", "text", "x", "y", "w", "h"].includes(k)) delete n[k]; continue; }
      switch (k) {
        case "type": if (!TYPES.includes(v)) throw httpErr(400, `Тип «${v}» невідомий. Можливі: ${TYPES.join(", ")}`); if (n.type !== v) this._zc = null; n.type = v; break;
        case "text": n.text = String(v).slice(0, 20000); break;
        case "color": if (!COLORS.includes(v)) throw httpErr(400, `Колір «${v}» невідомий. Можливі: ${COLORS.join(", ")}`); n.color = v; break;
        case "status": if (!STATUSES.includes(v)) throw httpErr(400, `Статус «${v}» невідомий. Можливі: ${STATUSES.filter(Boolean).join(", ")} або порожньо`); if (v) n.status = v; else delete n.status; break;
        case "icon": if (v && !ICONS.includes(v)) throw httpErr(400, `Іконка «${v}» невідома. Можливі: ${ICONS.join(", ")}`); if (v) n.icon = v; else delete n.icon; break;
        case "who": case "details": case "link": case "group": if (v === "") delete n[k]; else n[k] = String(v).slice(0, k === "details" ? 20000 : 200); break;
        case "locked": if (v) n.locked = true; else delete n.locked; break;
        case "x": case "y": case "w": case "h": { const x = +v; if (!Number.isFinite(x)) throw httpErr(400, k + " має бути числом"); n[k] = k === "w" || k === "h" ? Math.max(20, Math.min(20000, x)) : Math.max(-1e6, Math.min(1e6, x)); break; }
        case "fields": case "task": if (!isObj(v)) throw httpErr(400, k + " має бути об'єктом"); n[k] = {...(isObj(n[k]) ? n[k] : {}), ...JSON.parse(JSON.stringify(v))}; delete n[k].__proto__; for (const kk of Object.keys(n[k])) if (n[k][kk] === null) delete n[k][kk]; break;
        default: if ((k.startsWith("fields.") || k.startsWith("task.")) && /^(fields|task)\.[\w-]{1,40}$/.test(k) && !/^(fields|task)\.(__proto__|constructor|prototype)$/.test(k)) { const [a, b] = k.split("."); n[a] = isObj(n[a]) ? n[a] : {}; if (v === "" || v == null) delete n[a][b]; else n[a][b] = v; } else throw httpErr(400, "Невідоме поле блока: " + k);
      }
    }
    this.touched.add(id);
  }
  removeNode(id) {
    const n = this.nodes.get(id);
    if (n && n.locked) throw httpErr(409, `Блок ${id} заблоковано: спершу зніміть блокування (locked=null)`);
    this.nodes.delete(id); this.touched.add(id); this._zc = null;
    for (const [eid, e] of [...this.edges]) if (e.from === id || e.to === id) this.edges.delete(eid);
  }
  findEdge(from, to) { for (const [eid, e] of this.edges) if (e.from === from && e.to === to) return eid; return null; }
  connect(from, to, d = {}, skip) {
    const a = this.nodes.get(from), b = this.nodes.get(to);
    if (!a || !b) throw httpErr(400, "Стрілка має з'єднувати наявні блоки");
    if ((a.sheet || "") !== (b.sheet || "")) throw httpErr(400, "Стрілка не може з'єднувати блоки різних аркушів");
    if (from === to) throw httpErr(400, "Стрілка не може вести з блока в нього самого");
    // кілька стрілок між тими самими блоками: спершу стрілка з указаним id, далі — перша ще не згадана
    let eid = null;
    if (d.id != null && this.edges.has(String(d.id)) && this.edges.get(String(d.id)).from === from && this.edges.get(String(d.id)).to === to) eid = String(d.id);
    else for (const [k, x] of this.edges) if (x.from === from && x.to === to && !(skip && skip.has(k))) { eid = k; break; }
    const e = eid ? this.edges.get(eid) : {from, to, route: "elbow"};
    if (!eid) { eid = d.id && SEG.test(String(d.id)) && !this.edges.has(String(d.id)) ? String(d.id) : newId("ai_e"); this.edges.set(eid, e); }
    if (d.label !== undefined) { if (d.label) e.label = String(d.label).slice(0, 200); else delete e.label; }
    for (const [k, allowed] of [["style", ["solid", "dashed", "dotted"]], ["arrow", ["end", "both", "none"]], ["route", ["elbow", "curve", "straight"]], ["color", COLORS]]) {
      if (d[k] === undefined) continue;
      if (d[k] === null || d[k] === "") { delete e[k]; continue; }
      // відсутнє поле = типове значення: запис того самого (напр. Mermaid «-->» = solid/end) не змінює стрілку
      if (e[k] === undefined && d[k] === (k === "style" ? "solid" : k === "arrow" ? (e.style === "dotted" ? "none" : "end") : k === "route" ? "elbow" : null)) continue;
      if (!allowed.includes(d[k])) throw httpErr(400, `Стрілка: ${k} має бути одним із ${allowed.join(", ")}`);
      e[k] = d[k];
    }
    return eid;
  }

  /* ---------- розміщення ----------
     Контекст одного виклику: сусіди блоків, напрям аркуша й сітка вже розміщених блоків (швидкий пошук накладань) */
  ctx() {
    const outs = new Map(), ins = new Map();
    for (const e of this.edges.values()) { (outs.get(e.from) || outs.set(e.from, []).get(e.from)).push(e.to); (ins.get(e.to) || ins.set(e.to, []).get(e.to)).push(e.from); }
    return {outs, ins, dirs: new Map(), grids: new Map()};
  }
  grid(c, sheet) {
    let g = c.grids.get(sheet);
    if (!g) { g = {cells: new Map(), all: []}; c.grids.set(sheet, g); for (const [id, n] of this.on(sheet)) if (!n.__new && n.type !== "zone") this.gridAdd(g, id, this.box(id)); }
    return g;
  }
  gridAdd(g, id, b) {
    g.all.push([id, b]);
    for (let cx = Math.floor(b.x / 256); cx <= Math.floor((b.x + b.w) / 256); cx++) for (let cy = Math.floor(b.y / 256); cy <= Math.floor((b.y + b.h) / 256); cy++) { const k = cx + ":" + cy; (g.cells.get(k) || g.cells.set(k, []).get(k)).push([id, b]); }
  }
  collide(g, b, skip) {
    for (let cx = Math.floor((b.x - 24) / 256); cx <= Math.floor((b.x + b.w + 24) / 256); cx++) for (let cy = Math.floor((b.y - 20) / 256); cy <= Math.floor((b.y + b.h + 20) / 256); cy++) {
      for (const [oid, o] of g.cells.get(cx + ":" + cy) || []) if (oid !== skip && !(b.x + b.w + 24 <= o.x || b.x >= o.x + o.w + 24 || b.y + b.h + 20 <= o.y || b.y >= o.y + o.h + 20)) return o;
    }
    return null;
  }
  /** Поставити новий блок поруч із сусідами по стрілках, уникаючи накладань; zone — зона, куди має потрапити */
  place(id, zone, c = this.ctx()) {
    const n = this.nodes.get(id), sheet = n.sheet || "";
    if (!c.dirs.has(sheet)) c.dirs.set(sheet, this.dir(sheet));
    const dir = c.dirs.get(sheet), g = this.grid(c, sheet);
    const w = n.w, h = n.type === "zone" ? n.h : estH(n); n.h = h;
    const placed = oid => { const o = this.nodes.get(oid); return o && !o.__new && (o.sheet || "") === sheet; };
    const pred = (c.ins.get(id) || []).find(placed), succ = pred ? null : (c.outs.get(id) || []).find(placed);
    let x, y;
    if (pred) {
      const p = this.box(pred);
      const sibs = (c.outs.get(pred) || []).filter(t => t !== id && placed(t)).map(t => this.box(t));
      if (dir === "TB") { y = p.y + p.h + GAP_Y; x = p.x + p.w / 2 - w / 2; if (sibs.length) x = Math.max(...sibs.map(s => s.x + s.w)) + GAP_X; }
      else { x = p.x + p.w + GAP_X + 40; y = p.y + p.h / 2 - h / 2; if (sibs.length) y = Math.max(...sibs.map(s => s.y + s.h)) + GAP_Y / 2; }
    } else if (succ) {
      const s = this.box(succ);
      if (dir === "TB") { y = s.y - h - GAP_Y; x = s.x + s.w / 2 - w / 2; } else { x = s.x - w - GAP_X - 40; y = s.y + s.h / 2 - h / 2; }
    } else {
      if (!g.all.length) { x = 0; y = 0; } else { let bottom = -Infinity, left = Infinity; for (const [, b] of g.all) { bottom = Math.max(bottom, b.y + b.h); left = Math.min(left, b.x); } x = left; y = bottom + GAP_Y; }
    }
    const z = zone ? this.nodes.get(zone) : null;
    if (z) {
      const inside = x >= z.x + 16 && x + w <= z.x + z.w - 16 && y >= z.y + 48 && y + h <= z.y + z.h - 16;
      if (!inside) {
        const members = g.all.filter(([oid, b]) => oid !== id && b.x + b.w / 2 > z.x && b.x + b.w / 2 < z.x + z.w && b.y + b.h / 2 > z.y && b.y + b.h / 2 < z.y + z.h).map(([, b]) => b);
        x = z.x + 36; y = members.length ? Math.max(...members.map(b => b.y + b.h)) + 40 : z.y + 56;
        if (members.length && dir === "LR") { y = z.y + 56; x = Math.max(...members.map(b => b.x + b.w)) + GAP_X; }
      }
    }
    const b = {x: snap(x), y: snap(y), w, h};
    if (n.type !== "zone") for (let i = 0; i < 200; i++) {
      const o = this.collide(g, b, id); if (!o) break;
      if (dir === "TB") b.x = snap(o.x + o.w + GAP_X); else b.y = snap(o.y + o.h + 32);
    }
    n.x = b.x; n.y = b.y; delete n.__new;
    if (n.type !== "zone") this.gridAdd(g, id, b);
    if (z) { // зона розтягується під новий блок
      const r = Math.max(z.x + z.w, b.x + b.w + 36), bt = Math.max(z.y + z.h, b.y + b.h + 36);
      if (r !== z.x + z.w || bt !== z.y + z.h) { z.w = snap(r - z.x); z.h = snap(bt - z.y); this.touched.add(zone); }
    }
  }
  /** Звільнити місце під блоком (TB) або праворуч від нього (LR): усе, що далі за потоком, зсувається */
  makeRoom(fromId, id) {
    const f = this.box(fromId), n = this.nodes.get(id), sheet = n.sheet || "", dir = this.dir(sheet);
    const size = dir === "TB" ? estH(n) + GAP_Y : n.w + GAP_X + 40;
    const edge = dir === "TB" ? f.y + f.h + 1 : f.x + f.w + 1, moved = new Set();
    for (const [oid, o] of this.on(sheet)) {
      if (oid === id || o.__new) continue;
      const b = this.box(oid), start = dir === "TB" ? b.y : b.x, end = dir === "TB" ? b.y + b.h : b.x + b.w;
      if (start >= edge) { if (dir === "TB") o.y = (o.y || 0) + size; else o.x = (o.x || 0) + size; this.touched.add(oid); moved.add(oid); }
      else if (o.type === "zone" && end > edge) { if (dir === "TB") o.h = (o.h || 0) + size; else o.w = (o.w || 0) + size; this.touched.add(oid); }
    }
    // вигини стрілок між двома зсунутими блоками їдуть разом з ними (інакше лінія тягнеться до старого місця)
    if (moved.size) for (const [eid, e] of this.edges) {
      if (!moved.has(e.from) || !moved.has(e.to) || !(Array.isArray(e.wp) && e.wp.length || typeof e.mx === "number" || typeof e.my === "number")) continue;
      const d = {...e}, k = dir === "TB" ? 1 : 0;
      if (Array.isArray(d.wp)) d.wp = d.wp.map(p => Array.isArray(p) ? p.map((v, i) => i === k && typeof v === "number" ? v + size : v) : p);
      if (dir === "TB" && typeof d.my === "number") d.my += size;
      if (dir !== "TB" && typeof d.mx === "number") d.mx += size;
      this.edges.set(eid, d);
    }
  }
  /** Розставити всі нові блоки: спершу ті, в кого вже є розміщений сусід (обхід у ширину від розміщених) */
  placeNew(zones = new Map()) {
    const c = this.ctx();
    const pending = [...this.nodes].filter(([, n]) => n.__new).map(([id]) => id);
    if (!pending.length) return;
    for (const id of pending) if (this.nodes.get(id).type === "zone") this.place(id, null, c); // нові зони — першими, під схемою
    const left = new Set(pending.filter(id => this.nodes.get(id).__new));
    const near = id => [...(c.ins.get(id) || []), ...(c.outs.get(id) || [])];
    const queue = [...left].filter(id => near(id).some(o => this.nodes.get(o) && !this.nodes.get(o).__new));
    let qi = 0;
    const order = [...left];
    let oi = 0;
    while (left.size) {
      let id = null;
      while (qi < queue.length && !left.has(queue[qi])) qi++;
      if (qi < queue.length) id = queue[qi++];
      else { while (!left.has(order[oi])) oi++; id = order[oi]; }
      left.delete(id);
      this.place(id, zones.get(id), c);
      for (const o of near(id)) if (left.has(o)) queue.push(o);
    }
  }

  /** Автовкладка аркуша (той самий алгоритм, що в редакторі: dagre, зони як доріжки, нотатки-супутники) */
  layout(sheet, dir, zones = new Map()) {
    const D = getDagre(); if (!D) throw httpErr(501, "Модуль вкладки (dagre) недоступний на сервері");
    dir = dir === "LR" ? "LR" : dir === "TB" ? "TB" : this.dir(sheet);
    const N = new Map(this.on(sheet).map(([id]) => [id, this.box(id)]));
    // dagre працює синхронно й надлінійно: велика або заплутана схема заблокувала б увесь сервер на десятки секунд.
    // Тоді вкладку пропускаємо (нові блоки розставить placeNew), а агент отримує попередження layout_skipped
    if (layoutTooBig(N, this.edges)) { this.layoutSkipped = true; return; }
    // для нових блоків зону беремо з явної вказівки: їхні координати ще нульові, геометрія тут бреше
    const zoneFor = new Map(this.on(sheet).filter(([, n]) => n.type !== "zone").map(([id, n]) => [id, zones.has(id) ? zones.get(id) : n.__new ? null : this.zoneOf(id)]));
    for (const [id, n] of this.on(sheet)) { if (n.type !== "zone") n.h = N.get(id).h; delete n.__new; }
    const zoneIds = [...N.keys()].filter(id => this.nodes.get(id).type === "zone");
    const items = [...N.keys()].filter(id => this.nodes.get(id).type !== "zone");
    if (!items.length) return;
    const groupOf = new Map();
    for (const id of items) { const zid = zoneFor.get(id); groupOf.set(id, zid && N.has(zid) ? zid : "_free"); }
    const groups = new Map();
    for (const id of items) { const g = groupOf.get(id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(id); }
    for (const zid of zoneIds) if (!groups.has(zid)) groups.set(zid, []);
    const edges = [...this.edges.values()].filter(e => N.has(e.from) && N.has(e.to) && e.from !== e.to);
    const dotted = e => e.style === "dotted";
    const laid = [];
    for (const [gid, gids] of groups) {
      const set = new Set(gids), deg = new Map(gids.map(id => [id, 0]));
      for (const e of edges) if (!dotted(e) && set.has(e.from) && set.has(e.to)) { deg.set(e.from, deg.get(e.from) + 1); deg.set(e.to, deg.get(e.to) + 1); }
      const sat = new Map();
      for (const id of gids) { if (deg.get(id) > 0) continue; const e = edges.find(e => dotted(e) && (e.from === id || e.to === id)); if (!e) continue; const o = e.from === id ? e.to : e.from; if (set.has(o) && deg.get(o) > 0) sat.set(id, o); }
      const main = gids.filter(id => !sat.has(id)), pos = {};
      if (main.length) {
        const g = new D.graphlib.Graph({multigraph: true});
        g.setGraph({rankdir: dir, nodesep: dir === "TB" ? 56 : 44, ranksep: dir === "TB" ? 64 : 96, edgesep: 24, marginx: 0, marginy: 0});
        g.setDefaultEdgeLabel(() => ({}));
        for (const id of main) { const b = N.get(id); g.setNode(id, {width: b.w, height: b.h}); }
        let k = 0;
        for (const e of edges) if (!dotted(e) && set.has(e.from) && set.has(e.to) && !sat.has(e.from) && !sat.has(e.to)) g.setEdge(e.from, e.to, e.label ? {width: labelW(e.label), height: 26, labelpos: "c"} : {}, "k" + (k++));
        D.layout(g);
        for (const id of main) { const p = g.node(id), b = N.get(id); pos[id] = {x: p.x - b.w / 2, y: p.y - b.h / 2}; }
      }
      const offs = new Map();
      for (const [id, anc] of sat) {
        const a = pos[anc], an = N.get(anc), b = N.get(id), o = offs.get(anc) || 0;
        pos[id] = dir === "TB" ? {x: a.x + an.w + 48, y: a.y + o} : {x: a.x + o, y: a.y + an.h + 40};
        offs.set(anc, o + (dir === "TB" ? b.h + 16 : b.w + 16));
      }
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const [id, q] of Object.entries(pos)) { const b = N.get(id); x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + b.w); y2 = Math.max(y2, q.y + b.h); }
      if (x1 === Infinity) { x1 = y1 = 0; x2 = 320; y2 = 120; }
      const orig = gid === "_free" ? null : N.get(gid);
      laid.push({gid, pos, x1, y1, bw: x2 - x1, bh: y2 - y1, ox: orig ? orig.x : -1e9, oy: orig ? orig.y : -1e9});
    }
    let vertical = true;
    if (zoneIds.length > 1) { const zs = zoneIds.map(id => N.get(id)), xs = zs.map(z => z.x + z.w / 2), ys = zs.map(z => z.y + z.h / 2); vertical = (Math.max(...ys) - Math.min(...ys)) >= (Math.max(...xs) - Math.min(...xs)); }
    laid.sort((a, b) => vertical ? a.oy - b.oy : a.ox - b.ox);
    const PAD = 36, HEAD = 56, GAP = 48;
    const zl = laid.filter(l => l.gid !== "_free");
    const zoneW = Math.max(0, ...zl.map(l => l.bw + PAD * 2)), zoneH = Math.max(0, ...zl.map(l => l.bh + PAD + HEAD));
    const all = [...N.values()]; let cx = snap(Math.min(...all.map(b => b.x))), cy = snap(Math.min(...all.map(b => b.y)));
    if (!Number.isFinite(cx)) cx = cy = 0;
    for (const l of laid) {
      let ox, oy, w, h;
      if (l.gid === "_free") { w = l.bw; h = l.bh; ox = cx; oy = cy; }
      else {
        w = Math.max(vertical ? zoneW : l.bw + PAD * 2, 320); h = Math.max(vertical ? l.bh + PAD + HEAD : zoneH, 160);
        const z = this.nodes.get(l.gid); z.x = cx; z.y = cy; z.w = snap(w); z.h = snap(h); this.touched.add(l.gid);
        ox = cx + (w - l.bw) / 2; oy = cy + HEAD;
      }
      for (const [id, q] of Object.entries(l.pos)) { const n = this.nodes.get(id); n.x = snap(ox + q.x - l.x1); n.y = snap(oy + q.y - l.y1); this.touched.add(id); }
      if (vertical) cy += h + GAP; else cx += w + GAP;
    }
    for (const [, e] of this.edges) if (N.has(e.from) && N.has(e.to)) { for (const k of ["wp", "fp", "tp", "mx", "my"]) delete e[k]; if (e.fromSide) e.fromSide = "auto"; if (e.toSide) e.toSide = "auto"; }
  }

  /* ---------- різниця з базою ---------- */
  diff() {
    const ops = [], sum = {created: [], updated: [], deleted: [], edgesCreated: 0, edgesUpdated: 0, edgesDeleted: 0};
    for (const k of ["nodes", "edges"]) {
      const cur = this[k], orig = this.orig[k], col = `projects/${this.pid}/${k}`;
      for (const [id, d0] of cur) {
        const d = {...d0}; delete d.__new;
        const o = orig.get(id);
        if (!o) { ops.push({op: "set", path: `${col}/${id}`, data: d}); k === "nodes" ? sum.created.push(id) : sum.edgesCreated++; continue; }
        const patch = {};
        for (const f of new Set([...Object.keys(o), ...Object.keys(d)])) if (JSON.stringify(o[f]) !== JSON.stringify(d[f])) patch[f] = d[f] === undefined ? {__delete__: true} : d[f];
        if (Object.keys(patch).length) { ops.push({op: "update", path: `${col}/${id}`, data: patch}); k === "nodes" ? sum.updated.push(id) : sum.edgesUpdated++; }
      }
      for (const id of orig.keys()) if (!cur.has(id)) { ops.push({op: "delete", path: `${col}/${id}`}); k === "nodes" ? sum.deleted.push(id) : sum.edgesDeleted++; }
    }
    return {ops, sum};
  }
}

/* ======================= текстовий формат ======================= */
const q = s => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';
/* без лапок — лише те, що прочитається назад тим самим значенням (рядок "007" чи "true" лишається рядком) */
const bare = v => typeof v === "number" || typeof v === "boolean" ? String(v) : /^[A-Za-z0-9_.:@+~-]+$/.test(String(v)) && !/^(true|false|null|-?\d+(\.\d+)?)$/.test(String(v)) ? String(v) : q(v);
/** Порядок блоків для читання: по потоку від стартів, решта — зверху вниз */
function flowOrder(m, sheet) {
  const ids = m.on(sheet).map(([id]) => id), set = new Set(ids);
  const out = [], seen = new Set();
  const outs = new Map(ids.map(id => [id, []])), indeg = new Map(ids.map(id => [id, 0]));
  for (const [, e] of m.edgesOn(sheet)) if (set.has(e.from) && set.has(e.to)) { outs.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1); }
  const pos = id => { const b = m.box(id); return b.y * 10 + b.x / 1000; };
  const zones = ids.filter(id => m.node(id).type === "zone").sort((a, b) => pos(a) - pos(b));
  for (const z of zones) { out.push(z); seen.add(z); }
  const starts = ids.filter(id => !seen.has(id) && indeg.get(id) === 0 && outs.get(id).length).sort((a, b) => (m.node(b).type === "terminal") - (m.node(a).type === "terminal") || pos(a) - pos(b));
  const visit = s => { const st = [s]; while (st.length) { const id = st.shift(); if (seen.has(id)) continue; seen.add(id); out.push(id); st.push(...outs.get(id).filter(x => !seen.has(x)).sort((a, b) => pos(a) - pos(b))); } };
  for (const s of starts) visit(s);
  for (const id of ids.slice().sort((a, b) => pos(a) - pos(b))) if (!seen.has(id)) visit(id);
  return out;
}
function toText(m, sheet, {positions = false} = {}) {
  const sh = m.sheets().find(s => s.id === sheet) || {name: sheet};
  const lines = [`# Студія схем · проєкт «${m.project.name || m.pid}» (${m.pid}) · аркуш «${sh.name}»${sheet ? ` (${sheet})` : ""} · rev ${m.rev()}`];
  const roles = m.roles(); if (roles.length) lines.push(`# Ролі: ${roles.join(", ")}`);
  if (m.sheets().length > 1) lines.push(`# Аркуші: ${m.sheets().map(s => s.name + (s.id ? ` (${s.id})` : " (main)")).join(", ")}`);
  for (const id of flowOrder(m, sheet)) {
    const n = m.node(id), a = [];
    if (n.type === "zone") { a.push("zone", id, q(n.text || "")); }
    else {
      a.push("node", id, n.type, q(n.text || ""));
      if (n.who) a.push("who=" + bare(n.who));
      if (n.status) a.push("status=" + n.status);
      const def = (SHAPES[n.type] || {}).color; if (n.color && n.color !== def) a.push("color=" + n.color);
      if (n.icon) a.push("icon=" + n.icon);
      const z = m.zoneOf(id); if (z) a.push("zone=" + z);
      if (n.link) a.push("link=" + bare(n.link));
      if (n.group) a.push("group=" + bare(n.group));
      if (n.locked) a.push("locked=true");
      if (isObj(n.fields)) for (const [k, v] of Object.entries(n.fields)) if (v !== "" && v != null && /^[\w-]+$/.test(k)) a.push(`fields.${k}=${bare(v)}`);
      if (isObj(n.task)) for (const [k, v] of Object.entries(n.task)) if (v !== "" && v != null && /^[\w-]+$/.test(k)) a.push(`task.${k}=${bare(v)}`);
      if (n.details) a.push("details=" + q(n.details));
    }
    if (positions) { const b = m.box(id); a.push(`at=${Math.round(b.x)},${Math.round(b.y)}`, `size=${Math.round(n.w || b.w)},${Math.round(n.h || b.h)}`); }
    lines.push(a.join(" "));
  }
  const pairs = new Map();
  for (const [, e] of m.edgesOn(sheet)) { const k = e.from + ">" + e.to; pairs.set(k, (pairs.get(k) || 0) + 1); }
  for (const [eid, e] of m.edgesOn(sheet).sort((x, y) => { const a = m.box(x[1].from), b = m.box(y[1].from); return (a.y - b.y) || (a.x - b.x); })) {
    const a = ["edge", e.from, "->", e.to]; if (e.label) a.push(q(e.label));
    for (const k of ["style", "arrow", "route", "color"]) if (e[k] && !(k === "route" && e[k] === "elbow") && !(k === "arrow" && e[k] === "end") && !(k === "style" && e[k] === "solid")) a.push(`${k}=${e[k]}`);
    if (pairs.get(e.from + ">" + e.to) > 1) a.push("id=" + eid);
    lines.push(a.join(" "));
  }
  return lines.join("\n") + "\n";
}
function tokenize(line) {
  const out = []; let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === " " || c === "\t") { i++; continue; }
    if (c === "#") break;
    let key = null;
    const km = /^([A-Za-z_][\w.]*)=/.exec(line.slice(i));
    if (km) { key = km[1]; i += km[0].length; }
    let val;
    if (line[i] === '"') {
      let s = ""; i++;
      while (i < line.length && line[i] !== '"') { if (line[i] === "\\" && i + 1 < line.length) { const n = line[++i]; s += n === "n" ? "\n" : n; } else s += line[i]; i++; }
      if (line[i] !== '"') throw httpErr(400, "Незакриті лапки");
      i++; val = {s, quoted: true};
    } else {
      let s = ""; while (i < line.length && line[i] !== " " && line[i] !== "\t") s += line[i++];
      val = {s, quoted: false};
    }
    out.push(key ? {key, ...val} : val);
  }
  return out;
}
const typed = t => t.quoted ? t.s : t.s === "true" ? true : t.s === "false" ? false : t.s === "null" ? null : /^-?\d+(\.\d+)?$/.test(t.s) ? +t.s : t.s;
/** Розібрати текст у список інструкцій [{kind:"node"|"zone"|"edge"|"delete"|"delete-edge", …}] */
function parseText(text) {
  const out = [];
  String(text || "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim(); if (!line || line.startsWith("#")) return;
    let t; try { t = tokenize(line); } catch (e) { throw httpErr(400, `Рядок ${i + 1}: ${e.message}`); }
    const err = m => httpErr(400, `Рядок ${i + 1} «${line.slice(0, 80)}»: ${m}`);
    const kw = t.shift(); if (!kw || kw.key) throw err("очікується node, zone, edge або delete");
    const attrs = {}; const pos = [];
    for (const x of t) { if (x.key) attrs[x.key] = typed(x); else pos.push(x); }
    if (attrs.at !== undefined) { const [x, y] = String(attrs.at).split(",").map(Number); attrs.x = x; attrs.y = y; delete attrs.at; }
    if (attrs.size !== undefined) { const [w, h] = String(attrs.size).split(",").map(Number); attrs.w = w; attrs.h = h; delete attrs.size; }
    switch (kw.s) {
      case "node": case "zone": {
        const id = pos.shift(); if (!id || id.quoted) throw err("після node потрібен id блока");
        const st = {kind: "node", line: i + 1, id: id.s, attrs};
        if (kw.s === "zone") st.attrs.type = "zone";
        for (const p of pos) { if (!p.quoted && TYPES.includes(p.s) && st.attrs.type === undefined) st.attrs.type = p.s; else if (st.attrs.text === undefined) st.attrs.text = p.s; else throw err("зайве значення " + p.s); }
        out.push(st); break;
      }
      case "edge": {
        const [a, arrow, b, label, ...rest] = pos;
        if (!a || !arrow || arrow.s !== "->" || !b) throw err("формат: edge ВІД -> ДО \"підпис\"");
        if (rest.length) throw err("зайві значення");
        if (label) attrs.label = label.s;
        out.push({kind: "edge", line: i + 1, from: a.s, to: b.s, attrs}); break;
      }
      case "delete": {
        if (pos[0] && !pos[0].quoted && pos[0].s === "edge") { const [, a, arrow, b] = pos; if (!a || !arrow || arrow.s !== "->" || !b) throw err("формат: delete edge ВІД -> ДО"); out.push({kind: "delete-edge", line: i + 1, from: a.s, to: b.s}); }
        else { if (!pos[0]) throw err("delete: потрібен id"); for (const p of pos) out.push({kind: "delete", line: i + 1, ref: p.s}); }
        break;
      }
      default: throw err("невідома інструкція " + kw.s + " (є node, zone, edge, delete)");
    }
  });
  return out;
}

/* ======================= Mermaid ======================= */
const MM_OUT = {process: ['["', '"]'], decision: ['{"', '"}'], terminal: ['(["', '"])'], io: ['[/"', '"/]'], system: ['[("', '")]'], question: ['{{"', '"}}'], note: ['["', '"]'], text: ['["', '"]']};
const mmText = s => String(s || "").replace(/"/g, "#quot;").replace(/\|/g, "#124;").replace(/\n/g, "<br>");
function toMermaid(m, sheet) {
  const dir = m.dir(sheet) === "LR" ? "LR" : "TD";
  // id, що не годиться для Mermaid, отримує псевдонім x1, x2…, якого немає ні серед справжніх id аркуша, ні серед уже виданих
  const alias = new Map(), taken = new Set([...m.on(sheet)].map(([id]) => id)); let k = 0;
  const RESERVED = /^(end|graph|flowchart|subgraph|style|class|classDef|click|linkStyle|direction|default)$/i;
  const A = id => { if (!alias.has(id)) { let a = id; if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(id) || RESERVED.test(id)) { do a = "x" + (++k); while (taken.has(a)); } taken.add(a); alias.set(id, a); } return alias.get(id); };
  for (const [id] of m.on(sheet)) if (/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(id) && !RESERVED.test(id)) A(id); // спершу «свої» id, потім псевдоніми
  const lines = [`flowchart ${dir}`], ids = flowOrder(m, sheet), zoneMembers = new Map();
  for (const id of ids) { const z = m.zoneOf(id); if (z) { if (!zoneMembers.has(z)) zoneMembers.set(z, []); zoneMembers.get(z).push(id); } }
  const nodeLine = id => { const n = m.node(id), [o, c] = MM_OUT[n.type] || MM_OUT.process; return `${A(id)}${o}${mmText(n.text)}${c}${["question", "note", "text"].includes(n.type) ? ":::" + n.type : ""}`; };
  for (const id of ids) { const n = m.node(id); if (n.type === "zone") { lines.push(`subgraph ${A(id)}["${mmText(n.text)}"]`); for (const c of zoneMembers.get(id) || []) lines.push("  " + nodeLine(c)); lines.push("end"); } }
  for (const id of ids) { const n = m.node(id); if (n.type !== "zone" && !m.zoneOf(id)) lines.push(nodeLine(id)); }
  const onSheet = new Set(ids);
  for (const [, e] of m.edgesOn(sheet)) {
    if (!onSheet.has(e.to)) continue;
    const ar = e.arrow || (e.style === "dotted" ? "none" : "end"), dsh = e.style === "dotted" || e.style === "dashed"; // як на полотні: пунктир без arrow — без наконечника
    const op = (ar === "both" ? "<" : "") + (dsh ? "-.-" : "--") + (ar === "none" ? (dsh ? "" : "-") : ">");
    lines.push(`${A(e.from)} ${op}${e.label ? `|"${mmText(e.label)}"|` : ""} ${A(e.to)}`);
  }
  for (const [id, a] of alias) if (id !== a) lines.push(`%% id ${a} = ${id}`);
  return lines.join("\n") + "\n";
}
/** Mermaid flowchart -> ті самі інструкції, що й текстовий формат (підграфи стають зонами). Розбір — спільний з клієнтом (mermaid-core.js) */
function parseMermaid(text) {
  const r = parseMermaidCore(text, {zoneId: k => "ai_zone" + k + "_" + crypto.randomBytes(2).toString("hex")});
  if (!r) throw httpErr(400, "Це не Mermaid flowchart: перший рядок має бути «flowchart TD» або «graph LR»");
  const out = [];
  for (const z of r.zones) out.push({kind: "node", id: z.id, attrs: {type: "zone", text: z.title, ...(z.parent ? {zone: z.parent} : {})}, mermaid: true});
  for (const n of r.nodes) {
    const attrs = {};
    if (n.type) attrs.type = n.type;
    if (n.text != null) attrs.text = n.text; else if (n.type !== "zone") attrs.textIfNew = n.id;
    if (n.zone) attrs.zone = n.zone;
    out.push({kind: "node", id: n.id, attrs, mermaid: true});
  }
  for (const e of r.edges) out.push({kind: "edge", from: e.from, to: e.to, attrs: {style: e.style, arrow: e.arrow, ...(e.label ? {label: e.label} : {})}});
  return {statements: out, dir: r.dir === "LR" || r.dir === "RL" ? "LR" : "TB", skipped: r.skipped};
}

/** Застосувати інструкції тексту до моделі. mode: merge (типово) | replace (решта аркуша видаляється) */
function applyStatements(m, statements, sheet, {mode = "merge"} = {}) {
  const zones = new Map(), mentionedN = new Set(), mentionedE = new Set();
  if (statements.length > 5000) throw httpErr(413, "Забагато елементів за раз (понад 5000): розбийте запис на частини");
  if (mode === "replace" && !statements.some(s => s.kind === "node")) throw httpErr(400, "Режим replace з текстом без жодного блока стер би весь аркуш. Якщо саме це потрібно, видаліть блоки явно (delete)");
  const ren = new Map(); // id з тексту -> справжній id (Mermaid-id кирилицею тощо отримують новий id)
  const ref = r0 => { const r = ren.get(r0) || r0; if (m.nodes.has(r)) { if ((m.node(r).sheet || "") !== sheet) throw httpErr(400, `Блок ${r} лежить на іншому аркуші`); return r; } return m.resolve(r, sheet); };
  for (const st of statements.filter(s => s.kind === "node")) {
    const a = {...st.attrs}; const zone = a.zone; delete a.zone;
    const textIfNew = a.textIfNew; delete a.textIfNew;
    let id = st.id;
    if (m.nodes.has(id)) {
      const n = m.node(id);
      if ((n.sheet || "") !== sheet) throw httpErr(400, `Блок ${id} лежить на іншому аркуші`);
      if (st.mermaid && a.type && (a.type === "process" && ["note", "text"].includes(n.type))) delete a.type;
      m.setFields(id, a);
    } else {
      if (!SEG.test(id)) { if (ren.has(id)) { mentionedN.add(ren.get(id)); continue; } id = newId("ai_"); }
      if (a.text === undefined) a.text = textIfNew || "";
      const hasPos = a.x !== undefined && a.y !== undefined;
      id = m.addNode({id, ...a}, sheet);
      if (hasPos) delete m.node(id).__new;
      if (id !== st.id) ren.set(st.id, id);
      st.id = id;
    }
    mentionedN.add(id);
    if (zone !== undefined && zone !== null && zone !== "") zones.set(id, String(zone));
  }
  for (const [id, z0] of zones) { const z = ren.get(z0) || z0, zid = m.nodes.has(z) ? z : m.resolve(z, sheet, "Зона"); if (m.node(zid).type !== "zone") throw httpErr(400, `${z} — не зона`); zones.set(id, zid); }
  for (const st of statements) {
    if (st.kind === "edge") { const f = ref(st.from), t = ref(st.to); const eid = m.connect(f, t, st.attrs, mentionedE); mentionedE.add(eid); }
    else if (st.kind === "delete") m.removeNode(ref(st.ref));
    else if (st.kind === "delete-edge") { const eid = m.findEdge(ref(st.from), ref(st.to)); if (eid) m.edges.delete(eid); }
  }
  if (mode === "replace") {
    for (const [id] of m.on(sheet)) if (!mentionedN.has(id)) m.removeNode(id);
    for (const [eid] of m.edgesOn(sheet)) if (!mentionedE.has(eid)) m.edges.delete(eid);
  }
  // наявний блок, для якого вказано іншу зону, переноситься в неї
  for (const [id, zid] of zones) { const n = m.node(id); if (n && !n.__new && n.type !== "zone" && m.zoneOf(id) !== zid) { n.__new = true; } } // вкладеність зон (Mermaid-підграф у підграфі) не зберігається: zoneOf зони завжди null
  return zones;
}

/* ======================= перевірка якості ======================= */
function validate(m, sheet) {
  const issues = [];
  const add = (level, code, msg, ids) => issues.push({level, code, message: msg, nodes: ids || []});
  const nodes = m.on(sheet), ids = new Set(nodes.map(([id]) => id));
  const edges = [...m.edges].filter(([, e]) => ids.has(e.from) || ids.has(e.to));
  const out = new Map(), inn = new Map();
  for (const [id] of nodes) { out.set(id, []); inn.set(id, []); }
  const pairs = new Map();
  for (const [eid, e] of edges) {
    if (!m.nodes.has(e.from) || !m.nodes.has(e.to)) { add("error", "edge_missing_node", `Стрілка ${eid} посилається на відсутній блок`, [e.from, e.to].filter(x => m.nodes.has(x))); continue; }
    if ((m.node(e.from).sheet || "") !== (m.node(e.to).sheet || "")) add("error", "edge_cross_sheet", `Стрілка ${eid} з'єднує блоки різних аркушів`, [e.from, e.to]);
    if (e.from === e.to) add("warning", "self_loop", `Стрілка ${eid} веде в той самий блок`, [e.from]);
    const k = e.from + ">" + e.to; if (pairs.has(k)) add("warning", "duplicate_edge", `Дві стрілки між тими самими блоками`, [e.from, e.to]); pairs.set(k, eid);
    if (e.style === "dotted") continue;
    out.get(e.from) && out.get(e.from).push(e); inn.get(e.to) && inn.get(e.to).push(e);
  }
  const txt = id => `«${String(m.node(id).text || "").split("\n")[0].slice(0, 50)}»`;
  const flow = nodes.filter(([, n]) => FLOW.has(n.type) && n.type !== "question"), roles = m.roles();
  for (const [id, n] of nodes) {
    if (n.type !== "zone" && !String(n.text || "").trim()) add("warning", "empty_text", `Блок ${id} без тексту`, [id]);
    if (n.type === "decision") {
      const o = out.get(id);
      if (o.length < 2) add("warning", "decision_branches", `Рішення ${txt(id)} має ${o.length} вихід(и): потрібно щонайменше 2`, [id]);
      else if (o.some(e => !e.label)) add("warning", "decision_unlabeled", `У рішення ${txt(id)} є стрілки без підпису (так/ні)`, [id]);
    }
    // посилання на інший аркуш чи блок (link «sheet:…» / «node:…») — продовження процесу, а не тупик
    const cont = out.get(id).length || (typeof n.link === "string" && /^(sheet|node):./.test(n.link));
    if (FLOW.has(n.type) && n.type !== "question" && !cont && !inn.get(id).length && flow.length > 1) add("warning", "isolated", `Блок ${txt(id)} ні з чим не з'єднаний`, [id]);
    else if (FLOW.has(n.type) && !["terminal", "question"].includes(n.type) && inn.get(id).length && !cont) add("info", "dead_end", `Після ${txt(id)} процес обривається: додайте наступний крок або «Кінець»`, [id]);
    if (n.who && roles.length && !roles.includes(n.who)) add("info", "unknown_role", `Роль «${n.who}» у блоці ${txt(id)} не описана в ролях проєкту`, [id]);
  }
  if (flow.length > 3 && !flow.some(([, n]) => n.type === "terminal")) add("info", "no_terminal", "На схемі немає блоків «Старт/кінець»");
  const starts = flow.filter(([id, n]) => n.type === "terminal" && !inn.get(id).length && out.get(id).length).map(([id]) => id);
  if (starts.length) {
    const seen = new Set(starts), st = [...starts];
    while (st.length) { const id = st.pop(); for (const e of out.get(id) || []) if (!seen.has(e.to)) { seen.add(e.to); st.push(e.to); } }
    const lost = flow.filter(([id]) => !seen.has(id) && (inn.get(id).length || out.get(id).length)).map(([id]) => id);
    if (lost.length) add("info", "unreachable", `Від старту не досяжні ${lost.length} блок(и): ${lost.slice(0, 5).map(txt).join(", ")}`, lost.slice(0, 20));
  }
  const boxes = nodes.filter(([, n]) => n.type !== "zone").map(([id]) => [id, m.box(id)]);
  if (boxes.length < 1500) {
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, A] = boxes[i], [b, B] = boxes[j];
      if (A.x < B.x + B.w - 4 && B.x < A.x + A.w - 4 && A.y < B.y + B.h - 4 && B.y < A.y + A.h - 4) add("warning", "overlap", `Блоки ${txt(a)} і ${txt(b)} накладаються`, [a, b]);
    }
  }
  const rank = {error: 0, warning: 1, info: 2};
  return issues.sort((a, b) => rank[a.level] - rank[b.level]);
}

module.exports = {Model, LAYOUT_LIMITS, layoutCost, SHAPES, TYPES, COLORS, STATUSES, ICONS, toText, parseText, toMermaid, parseMermaid, applyStatements, validate, hash, estH, getDagre};

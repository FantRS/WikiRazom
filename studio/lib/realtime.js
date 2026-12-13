"use strict";
/*
 * Реальний час через Server-Sent Events.
 *   GET  /api/stream                     відкриває потік, перша подія hello {cid, seq}
 *   POST /api/stream/{cid}/sub           {col, on:true|false}  підписка на колекцію
 *   POST /api/stream/{cid}/room          {room}                приєднатися до кімнати (присутність)
 *   POST /api/stream/{cid}/presence      {state}               оновити свій стан (курсор, виділення…)
 * Клієнт отримує лише зміни (дельти) підписаних колекцій, а не весь список.
 */
const crypto = require("crypto");
const {httpErr, projectOf, now, parsePath} = require("./util");

const MAX_PRESENCE = 4096;
const MAX_BUFFERED = 4 * 1024 * 1024;
const MAX_QUEUED = 5000; // подій у черзі перевірки прав (режим wiki)

/** Стан присутності приходить від клієнта і потрапляє в чужі браузери: залишаємо лише прості значення обмеженого розміру */
function cleanPresence(v, depth = 0) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") return v.slice(0, 200);
  if (typeof v === "boolean" || v === null) return v;
  if (depth > 3) return null;
  if (Array.isArray(v)) return v.slice(0, 20).map(x => cleanPresence(x, depth + 1));
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v).slice(0, 20)) if (k !== "__proto__") o[k.slice(0, 40)] = cleanPresence(x, depth + 1); return o; }
  return null;
}

/** Режим WikiRazom: права перевіряються заново через auth.revalidate (асинхронно, з бази wiki) перед кожною подією */
const wikiMode = h => typeof h.auth.revalidate === "function";
/** Чи може принципал бачити хоч щось (інакше потік треба закрити, коли доступ щойно втрачено) */
const canRead = p => !!p && (p.role === "admin" || p.access === "all" || (p.access instanceof Set && p.access.size > 0));
const sigOf = x => x.role + "|" + (x.access === "all" ? "all" : [...x.access].sort().join(","));
const frames = new WeakMap();
const changeFrame = ev => { let f = frames.get(ev); if (!f) { f = `event: change\ndata: ${JSON.stringify({seq: ev.seq, col: ev.col, id: ev.id, op: ev.op, data: ev.data})}\n\n`; frames.set(ev, f); } return f; };

class Hub {
  constructor(store, auth) {
    this.store = store; this.auth = auth;
    this.clients = new Map();
    this.rooms = new Map();      // room -> Set(cid)
    this.dirtyRooms = new Set();
    this.flushTimer = null;
    this.agents = new Map();     // room -> Map(key -> віртуальний учасник-агент)
    this.pend = new Map();       // клієнт -> кадри змін, ще не відправлені (один write на клієнта за цикл подій)
    this.pendSched = false;
    store.on("change", ev => this.onChange(ev));
    store.on("reset", () => { for (const c of [...this.clients.values()]) this.emit(c, "reset", {}); });
    // ping — справжня подія (не коментар): клієнт бачить її й помічає «завислий» потік
    this.ping = setInterval(() => { for (const c of [...this.clients.values()]) { if (this.fresh(c)) this.write(c, "ping", {t: now()}); } }, 20000);
    this.ping.unref();
  }

  raw(c, chunk) {
    try {
      if (c.res.writableLength > MAX_BUFFERED) { this.drop(c); return; }
      c.res.write(chunk);
    } catch (e) { this.drop(c); }
  }
  write(c, event, data) {
    this.flushOne(c); // службові події (access, bye, reset) — після вже поставлених у чергу змін, а не перед ними
    this.raw(c, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  flushOne(c) { const q = this.pend.get(c); if (q) { this.pend.delete(c); this.raw(c, q.join("")); } }
  flushPend() {
    this.pendSched = false;
    const m = this.pend; this.pend = new Map();
    for (const [c, q] of m) if (this.clients.has(c.cid)) this.raw(c, q.join(""));
  }
  /** Подія клієнту: у режимі wiki — лише після перевірки прав (черга), інакше одразу */
  emit(c, event, data, extra) {
    if (wikiMode(this)) return this.enqueue(c, {event, data, ...extra});
    this.write(c, event, data);
  }
  /** Додає кадр у чергу відправки клієнта (той самий ліміт буфера, що й для змін) */
  push(c, frame) {
    let q = this.pend.get(c); if (!q) { q = []; q.n = 0; this.pend.set(c, q); }
    q.n += frame.length; if (q.n + c.res.writableLength > MAX_BUFFERED) { this.drop(c); return; }
    q.push(frame);
    if (!this.pendSched) { this.pendSched = true; setImmediate(() => this.flushPend()); }
  }
  /* ---------- режим wiki: черга подій клієнта, права перевіряються перед кожною партією ---------- */
  enqueue(c, item) {
    if (!this.clients.has(c.cid)) return;
    // як і буфер: клієнт, що не встигає за імпортом, перепідключиться й перечитає дані, а не копить їх у пам'яті
    if (c.queue.length >= MAX_QUEUED) { this.drop(c); return; }
    c.queue.push(item);
    if (!c.draining) this.drain(c);
  }
  async drain(c) {
    c.draining = true;
    try {
      while (c.queue.length && this.clients.has(c.cid)) {
        const batch = c.queue.splice(0);
        // перевірка починається після того, як партія вже в черзі: жодна подія не йде за застарілим дозволом
        const p = await this.reverify(c);
        if (!p) break;
        for (const it of batch) { if (!this.clients.has(c.cid)) break; this.deliver(c, p, it); }
      }
    } catch (e) {
      this.drop(c); // невідома помилка перевірки: закриваємо потік, а не доставляємо без дозволу
    } finally {
      c.draining = false;
    }
  }
  /** Заново виводить права з wiki. Повертає оновлений принципал або null (потік закрито з подією bye/auth) */
  async reverify(c) {
    let next = null;
    try { next = await this.auth.revalidate(c.principal); } catch (e) { next = null; }
    if (!this.clients.has(c.cid)) return null;
    if (!next || (canRead(c.principal) && !canRead(next))) { this.write(c, "bye", {reason: "auth"}); this.drop(c); return null; }
    if (sigOf(next) !== sigOf(c.principal)) this.push(c, `event: access\ndata: ${JSON.stringify({role: next.role})}\n\n`);
    c.principal = next;
    this.keepRoom(c); // доступ до проєкту кімнати відкликано, а потік лишився (є інші проєкти): місце в кімнаті звільняється
    return next;
  }
  deliver(c, p, it) {
    if (!it) return; // лише перевірка прав
    if (it.change) {
      const ev = it.change;
      if (!this.visible(p, ev.col, ev.id, ev.data)) return;
      this.push(c, changeFrame(ev));
      return;
    }
    if (it.room && !this.auth.hasAccess(p, it.room.replace(/^p-/, ""))) return;
    this.push(c, `event: ${it.event}\ndata: ${JSON.stringify(it.data)}\n\n`);
  }

  connect(req, res, principal) {
    const cid = crypto.randomBytes(8).toString("hex");
    res.writeHead(200, {"Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no"});
    res.write("retry: 2000\n\n");
    const mine = [...this.clients.values()].filter(x => x.principal.kind === principal.kind && x.principal.id === principal.id);
    // не більше 30 потоків на користувача: найстарший закривається з подією bye, і та вкладка не перепідключається сама
    if (mine.length >= 30) { this.write(mine[0], "bye", {reason: "evicted"}); this.drop(mine[0]); }
    const c = {cid, res, principal, subs: new Set(), room: null, presence: null, at: now(), pAt: 0, queue: [], draining: false};
    this.clients.set(cid, c);
    req.on("close", () => this.drop(c));
    this.write(c, "hello", {cid, seq: this.store.seq});
    return cid;
  }
  /** Права клієнта могли змінитися (користувача вимкнено, токен відкликано, змінено доступ): беремо актуальні або закриваємо потік */
  fresh(c) {
    if (wikiMode(this)) {
      // Синхронний виклик (підписка, кімната): повертаємо останній перевірений принципал і запускаємо нову перевірку
      if (!this.clients.has(c.cid)) return null;
      this.enqueue(c, null);
      return c.principal;
    }
    const p = this.auth.refresh(c.principal);
    if (!p) { this.write(c, "bye", {reason: "auth"}); this.drop(c); return null; }
    if (p !== c.principal) {
      // змінилися роль або доступ до проєктів: клієнт перечитає свої права й список проєктів
      const was = sigOf(c.principal);
      c.principal = p;
      if (sigOf(p) !== was) this.write(c, "access", {role: p.role});
    }
    this.keepRoom(c); // автономний режим: доступ до проєкту кімнати міг зникнути без жодної зміни потоку
    return p;
  }
  /** Перевірити права всіх відкритих потоків зараз (після виходу, зміни ролі, відкликання доступу) */
  recheck() {
    if (wikiMode(this)) { for (const c of [...this.clients.values()]) this.enqueue(c, null); return; }
    for (const c of [...this.clients.values()]) this.fresh(c);
  }
  /** Periodic sweep: wiki grants can change without any studio event, so streams are re-checked regularly. */
  sweep() { this.recheck(); }
  drop(c) {
    this.pend.delete(c);
    c.queue = [];
    if (!this.clients.delete(c.cid)) return;
    this.leaveRoom(c);
    try { c.res.end(); } catch (e) { /* ignore */ }
  }
  get(cid, principal) {
    const c = this.clients.get(cid);
    if (!c || (principal && (c.principal.kind !== principal.kind || c.principal.id !== principal.id))) throw httpErr(404, "Потік не знайдено. Перепідключіться");
    return c;
  }

  subscribe(cid, principal, col, on) {
    const c = this.get(cid, principal);
    if (on) {
      const p = this.fresh(c); if (!p) throw httpErr(401, "Сесію завершено");
      const parsed = parsePath(col);
      if (!parsed || parsed.id) throw httpErr(400, "Некоректна колекція");
      if (c.subs.size >= 60) throw httpErr(429, "Забагато підписок");
      if (!this.auth.can(p, "read", parsed.col, null)) throw httpErr(403, "Немає доступу до колекції");
      c.subs.add(parsed.col);
    } else c.subs.delete(col);
    return {seq: this.store.seq};
  }

  /** Кадр події серіалізується один раз (а не для кожного клієнта) і відправляється пакетом наприкінці циклу подій */
  onChange(ev) {
    if (wikiMode(this)) {
      for (const c of [...this.clients.values()]) if (c.subs.has(ev.col)) this.enqueue(c, {change: ev});
      return;
    }
    let frame = null;
    for (const c of this.clients.values()) {
      if (!c.subs.has(ev.col)) continue;
      const p = this.fresh(c); if (!p) continue;
      if (!this.visible(p, ev.col, ev.id, ev.data)) continue;
      if (frame === null) frame = changeFrame(ev);
      // черга теж рахується в ліміт буфера: клієнт, що не встигає (імпорт на тисячі блоків), закривається і перечитує дані, а не накопичує МБ у пам'яті
      let q = this.pend.get(c); if (!q) { q = []; q.n = 0; this.pend.set(c, q); }
      q.n += frame.length; if (q.n + c.res.writableLength > MAX_BUFFERED) { this.drop(c); continue; }
      q.push(frame);
    }
    if (this.pend.size && !this.pendSched) { this.pendSched = true; setImmediate(() => this.flushPend()); }
  }
  visible(p, col, id, data) {
    if (p.role === "admin") return true;
    if (col === "templates" && data) return this.auth.can(p, "read", col, id) && this.auth.templateVisible(p, data);
    if (col === "projects") return this.auth.hasAccess(p, id);
    return this.auth.can(p, "read", col, id);
  }

  /* ---------- presence ---------- */
  /** Чи має принципал доступ до проєкту, якому належить кімната ("p-<проєкт>") */
  canRoom(p, room) { return !!p && !!room && this.auth.hasAccess(p, room.replace(/^p-/, "")); }
  /** Доступ до кімнати відсутній: клієнт виходить з неї, а його присутність більше не ходить до інших. Повертає true, якщо місце лишилось */
  keepRoom(c, p = c.principal) {
    if (!c.room || this.canRoom(p, c.room)) return true;
    this.leaveRoom(c);
    return false;
  }
  joinRoom(cid, principal, room) {
    const c = this.get(cid, principal);
    if (!room) { this.leaveRoom(c); return; }
    const m = /^p-(.+)$/.exec(room || "");
    if (!this.fresh(c)) throw httpErr(401, "Сесію завершено");
    if (!m || !this.canRoom(principal || c.principal, room)) throw httpErr(403, "Немає доступу до кімнати");
    this.leaveRoom(c);
    c.room = room; c.presence = {};
    if (!this.rooms.has(room)) this.rooms.set(room, new Set());
    this.rooms.get(room).add(cid);
    this.markRoom(room);
  }
  leaveRoom(c) {
    if (!c.room) return;
    const set = this.rooms.get(c.room);
    if (set) { set.delete(c.cid); if (!set.size) this.rooms.delete(c.room); }
    const room = c.room; c.room = null; c.presence = null;
    if (this.rooms.has(room)) this.markRoom(room);
  }
  setPresence(cid, principal, state) {
    const c = this.get(cid, principal);
    // права перевіряються за поточним запитом: потік може ще пам'ятати доступ, який уже відкликано
    if (c.room && !this.keepRoom(c, principal || c.principal)) throw httpErr(403, "Немає доступу до кімнати");
    if (!c.room) throw httpErr(409, "Спершу приєднайтеся до кімнати");
    if (state == null || typeof state !== "object" || Array.isArray(state)) throw httpErr(400, "state має бути об'єктом");
    if (JSON.stringify(state).length > MAX_PRESENCE) throw httpErr(413, "Стан завеликий");
    c.presence = cleanPresence(state); c.pAt = now();
    this.markRoom(c.room);
  }
  /** Агент щойно змінив схему: показуємо його в кімнаті проєкту на 20 с (курсор + підсвічені блоки) */
  agentActivity(pid, p, ids, sheet, verb) {
    const room = "p-" + pid; // точний id проєкту: різні проєкти не діляться кімнатою
    const nodes = (ids || []).map(id => [id, this.store.get(`projects/${pid}/nodes`, id)]).filter(([, n]) => n);
    const first = nodes[0] && nodes[0][1];
    const key = p.kind + ":" + p.id;
    if (!this.agents.has(room)) this.agents.set(room, new Map());
    const prev = this.agents.get(room).get(key);
    const name = String(p.name || "Агент").replace(/^токен «(.*)»$/, "$1");
    const presence = {agent: true, name: name.slice(0, 60), verb: verb || "змінює", hl: nodes.map(([id]) => id).slice(0, 40), sh: sheet ?? (first ? first.sheet || "" : "")};
    if (first) { presence.x = Math.round((first.x || 0) + (first.w || 200) / 2); presence.y = Math.round((first.y || 0) + (first.h || 80) / 2); }
    else if (prev) { presence.x = prev.presence.x; presence.y = prev.presence.y; }
    this.agents.get(room).set(key, {peer: "agent-" + p.id, by: p.id, presence, updatedAt: now(), exp: now() + 20000});
    this.markRoom(room);
    clearTimeout(this.agentTimer);
    this.agentTimer = setTimeout(() => this.expireAgents(), 20500);
    if (this.agentTimer.unref) this.agentTimer.unref();
  }
  expireAgents() {
    const t = now();
    for (const [room, m] of this.agents) {
      let changed = false;
      for (const [k, a] of m) if (a.exp <= t) { m.delete(k); changed = true; }
      if (!m.size) this.agents.delete(room);
      if (changed) this.markRoom(room);
    }
    if (this.agents.size) { this.agentTimer = setTimeout(() => this.expireAgents(), 5000); if (this.agentTimer.unref) this.agentTimer.unref(); }
  }
  markRoom(room) {
    this.dirtyRooms.add(room);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushRooms(), 60);
  }
  flushRooms() {
    this.flushTimer = null;
    for (const room of this.dirtyRooms) {
      const set = this.rooms.get(room); if (!set) continue;
      // присутність ходить лише між тими, хто досі має доступ до проєкту: відкликаний клієнт не передає свою і не отримує чужу
      const peers = [...set].map(id => this.clients.get(id)).filter(c => c && c.room === room && this.canRoom(c.principal, room)).map(c => ({peer: c.cid, by: c.principal.id, presence: c.presence || {}, updatedAt: c.pAt || c.at}));
      for (const a of (this.agents.get(room) || new Map()).values()) if (a.exp > now()) peers.push({peer: a.peer, by: a.by, presence: a.presence, updatedAt: a.updatedAt, agent: true});
      for (const c of [...this.clients.values()]) if (c.room === room && this.canRoom(c.principal, room)) this.emit(c, "presence", {room, peers}, {room});
    }
    this.dirtyRooms.clear();
  }
  close() { clearInterval(this.ping); clearTimeout(this.agentTimer); for (const c of [...this.clients.values()]) this.drop(c); }
}

module.exports = {Hub};

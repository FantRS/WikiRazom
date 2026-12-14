"use strict";
/*
 * Сховище документів: колекції -> {id: документ}.
 * Два рушії з однаковим інтерфейсом:
 *   SqliteStore — studio.db (SQLite у режимі WAL, вбудований у Node 22.5+), типовий;
 *   JsonStore   — знімок db.json + журнал journal.ndjson (для старих Node або STORE=json).
 * Спільне: номер зміни seq, ревізія кожного проєкту (для If-Match), кільце останніх змін (для агентів і вебхуків).
 */
const fs = require("fs");
const path = require("path");
const {EventEmitter} = require("events");
const {isObj, clone, mergeDeep, httpErr, projectOf, now} = require("./util");

const MAX_DOC = 512 * 1024;
const COMPACT_LINES = 4000;
const COMPACT_BYTES = 6 * 1024 * 1024;
const RING = 20000;
const CACHE_BYTES = 64 * 1024 * 1024, CACHE_DOC = 32 * 1024;

class BaseStore extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.seq = 0;
    this.revs = new Map();   // pid -> seq останньої зміни проєкту
    this.ring = [];          // останні зміни {seq, col, id, op, by, at}
    this.ringFloor = 0;      // зміни з seq <= ringFloor уже невідомі (були до запуску або випали з кільця)
    this.waiters = new Map(); // pid ("" — будь-який проєкт) -> Set({since, fin}) довгих опитувань
    this.on("reset", () => { for (const set of [...this.waiters.values()]) for (const w of [...set]) w.fin(true); });
  }
  /** Ревізія проєкту: змінюється з кожним записом будь-якого документа проєкту */
  revOf(pid) { return this.revs.get(pid) || 0; }
  /** Зміни проєкту після seq (з кільця останніх змін); truncated=true, якщо частина вже випала */
  changesSince(pid, since, limit = 500) {
    const out = [];
    for (let i = this.ring.length - 1; i >= 0; i--) {
      const e = this.ring[i];
      if (e.seq <= since) break;
      if (!pid || projectOf(e.col, e.id) === pid) out.push(e);
    }
    out.reverse();
    // частина змін могла бути до перезапуску сервера або випасти з кільця: агентові слід перечитати схему
    const truncated = since < this.ringFloor;
    return {changes: out.slice(0, limit), more: out.length > limit, truncated, seq: this.seq};
  }
  /** Дочекатися змін проєкту (довге опитування). Очікувачі лежать у this.waiters (pid -> Set), а не в слухачах «change»:
      запис будить лише тих, хто чекає саме цей проєкт; signal (обрив з'єднання клієнта) знімає очікування одразу */
  waitChange(pid, since, ms, signal) {
    if (this._hasChange(pid, since)) return Promise.resolve(true);
    if (signal && signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      const key = pid || "", w = {since, fin: null};
      const onAbort = () => w.fin(false);
      const t = setTimeout(() => w.fin(false), ms);
      w.fin = v => {
        clearTimeout(t);
        const set = this.waiters.get(key); if (set) { set.delete(w); if (!set.size) this.waiters.delete(key); }
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve(v);
      };
      if (!this.waiters.has(key)) this.waiters.set(key, new Set());
      this.waiters.get(key).add(w);
      if (signal) signal.addEventListener("abort", onAbort, {once: true});
    });
  }
  /** Завершує всі довгі опитування зараз: кожне повертається так, ніби його час минув (для зупинки сервера). */
  endWaits() {
    for (const set of [...this.waiters.values()]) for (const w of [...set]) w.fin(false);
  }
  /** Чи є зміни проєкту після since (службові мітки norev не рахуються: вони не змінюють ревізію) */
  _hasChange(pid, since) {
    if (since < this.ringFloor) return true;
    for (let i = this.ring.length - 1; i >= 0; i--) { const e = this.ring[i]; if (e.seq <= since) break; if (!e.nr && (!pid || projectOf(e.col, e.id) === pid)) return true; }
    return false;
  }
  _wake(events) {
    if (!this.waiters.size) return;
    for (const e of events) {
      if (e.meta && e.meta.norev) continue;
      for (const key of [projectOf(e.col, e.id) || "\0", ""]) {
        const set = this.waiters.get(key); if (!set) continue;
        for (const w of [...set]) if (e.seq > w.since) w.fin(true);
      }
    }
  }
  _track(events) {
    for (const e of events) {
      const pid = projectOf(e.col, e.id);
      if (pid && !(e.meta && e.meta.norev)) this.revs.set(pid, e.seq);
      this.ring.push({seq: e.seq, col: e.col, id: e.id, op: e.op, by: (e.meta && e.meta.by) || null, at: e.at, ...(e.meta && e.meta.norev ? {nr: true} : {})});
    }
    if (this.ring.length > RING * 1.2) { this.ring.splice(0, this.ring.length - RING); this.ringFloor = this.ring[0].seq - 1; }
  }
  /** Підготувати пакет: перевірити й обчислити нові стани (без запису) */
  _stage(ops) {
    const staged = [];
    const view = new Map();
    const cur = (col, id) => { const k = col + "\0" + id; return view.has(k) ? view.get(k) : this.get(col, id); };
    for (const op of ops) {
      const {col, id} = op;
      if (op.op === "delete") { view.set(col + "\0" + id, undefined); staged.push({o: "del", c: col, i: id}); continue; }
      if (!isObj(op.data)) throw httpErr(400, "Документ має бути JSON-об'єктом");
      // update змінює наявний документ; якщо його вже видалили — помилка (або пропуск для клієнтських пакетів),
      // а не новий «привид» лише з кількома полями
      if (op.op === "update" && cur(col, id) === undefined) { if (op.skipMissing) continue; throw httpErr(404, `Документ не існує: ${col}/${id}. Використайте set`); }
      const next = op.op === "update" ? mergeDeep(cur(col, id), op.data) : mergeDeep({}, op.data);
      const json = JSON.stringify(next);
      if (json.length > MAX_DOC / 3 && Buffer.byteLength(json) > MAX_DOC) throw httpErr(413, "Документ більший за 512 КБ");
      view.set(col + "\0" + id, next);
      staged.push({o: "set", c: col, i: id, d: next, json}); // json — щоб сховище не серіалізувало документ удруге
    }
    return staged;
  }
  _emitAll(events) {
    this._track(events);
    for (const e of events) this.emit("change", e);
    this._wake(events);
  }
  set(col, id, data, meta) { return this.applyOps([{op: "set", col, id, data}], meta); }
  update(col, id, data, meta) { return this.applyOps([{op: "update", col, id, data}], meta); }
  delete(col, id, meta) { return this.applyOps([{op: "delete", col, id}], meta); }
  count(col) { return this.list(col).length; }
  /** Документи колекції як [id, JSON-рядок] — для потокового експорту без повторного розбору */
  rawRows(col) { return this.list(col).map(d => [d.id, JSON.stringify(d.data)]); }
  /** Знімок бази у вигляді JSON-тексту {__v, seq, data} частинами, з паузами для циклу подій (резервна копія) */
  async *dumpJson(every = 2000) {
    const seq = this.seq;
    // колекції копіюються поверхнево: документи при записі замінюються, а не змінюються на місці — знімок узгоджений
    const data = this.data ? Object.entries(this.data).map(([c, m]) => [c, {...m}]) : [];
    let buf = `{"__v":2,"seq":${seq},"data":{`, n = 0, firstC = true;
    for (const [c, m] of data) {
      buf += (firstC ? "" : "},") + JSON.stringify(c) + ":{"; firstC = false;
      let first = true;
      for (const [id, d] of Object.entries(m)) {
        buf += (first ? "" : ",") + JSON.stringify(id) + ":" + JSON.stringify(d); first = false;
        if (++n % every === 0) { yield buf; buf = ""; await new Promise(r => setImmediate(r)); }
      }
    }
    yield buf + (firstC ? "" : "}") + "}}";
  }
  /** Видалити всі колекції проєкту (каскад) */
  purgeProject(pid, meta) {
    const ops = [];
    for (const col of this.colsOfProject(pid)) for (const d of this.list(col)) ops.push({op: "delete", col, id: d.id});
    for (let i = 0; i < ops.length; i += 2000) this.applyOps(ops.slice(i, i + 2000), meta);
    return ops.length;
  }
}

/* ======================= JSON-файли ======================= */
class JsonStore extends BaseStore {
  constructor(dir, seedFile, {readOnly = false, memory = false} = {}) {
    super();
    this.kind = "json";
    this.readOnly = readOnly;
    this.dir = dir;
    this.dbFile = path.join(dir, "db.json");
    this.journalFile = path.join(dir, "journal.ndjson");
    fs.mkdirSync(dir, {recursive: true});
    this.data = {};
    this.jLines = 0;
    this.jBytes = 0;
    if (!memory) this._load(seedFile);
    this.ringFloor = this.seq;
    if (readOnly) return; // лише читання (експорт, міграція): журнал працюючого сервера не чіпаємо
    // У Windows режим "a" не дозволяє обрізати файл після знімка. Пишемо явно в кінець журналу.
    this.jfd = fs.openSync(this.journalFile, fs.constants.O_CREAT | fs.constants.O_RDWR);
    try {
      if (this.jLines > 0) this.compact();
    } catch (err) {
      fs.closeSync(this.jfd);
      throw err;
    }
  }

  _load(seedFile) {
    let base = null;
    if (fs.existsSync(this.dbFile)) base = JSON.parse(fs.readFileSync(this.dbFile, "utf8"));
    else if (seedFile && fs.existsSync(seedFile)) { base = JSON.parse(fs.readFileSync(seedFile, "utf8")); this.seeded = true; }
    if (base && base.__v === 2) { this.data = base.data || {}; this.seq = base.seq || 0; for (const [k, v] of Object.entries(base.revs || {})) this.revs.set(k, v); }
    else if (base) this.data = base; // старий формат: {колекція:{...}}
    if (fs.existsSync(this.journalFile)) {
      const lines = fs.readFileSync(this.journalFile, "utf8").split("\n");
      for (const line of lines) {
        if (!line.trim()) continue;
        let e; try { e = JSON.parse(line); } catch (err) { continue; } // обірваний останній рядок ігноруємо
        this.jLines++; this.jBytes += line.length + 1;
        if (e.s <= this.seq) continue;
        this._apply(e.c, e.i, e.o, e.d);
        this.seq = e.s;
        const pid = projectOf(e.c, e.i); if (pid && !e.nr) this.revs.set(pid, e.s);
      }
    }
  }

  get(col, id) { const c = Object.hasOwn(this.data, col) ? this.data[col] : undefined; return c && Object.hasOwn(c, id) ? c[id] : undefined; }
  list(col, limit) {
    const c = (Object.hasOwn(this.data, col) && this.data[col]) || {};
    const ids = Object.keys(c).sort();
    return (limit ? ids.slice(0, limit) : ids).map(id => ({id, data: c[id]}));
  }
  count(col) { const c = Object.hasOwn(this.data, col) && this.data[col]; return c ? Object.keys(c).length : 0; }
  cols() { return Object.keys(this.data); }
  colsOfProject(pid) { return Object.keys(this.data).filter(c => c === "projects/" + pid || c.startsWith("projects/" + pid + "/")); }

  _apply(col, id, op, data) {
    if (op === "del") {
      if (this.data[col]) { delete this.data[col][id]; if (!Object.keys(this.data[col]).length) delete this.data[col]; }
    } else {
      (this.data[col] = this.data[col] || {})[id] = data;
    }
  }

  /** Застосувати кілька операцій атомарно. op: {op:"set"|"update"|"delete", col, id, data} */
  applyOps(ops, meta) {
    const staged = this._stage(ops);
    const events = [];
    let out = "";
    const at = now();
    for (const s of staged) {
      const seq = ++this.seq;
      const e = {s: seq, o: s.o, c: s.c, i: s.i};
      if (s.o === "set") e.d = s.d;
      if (meta && meta.norev) e.nr = 1;
      out += JSON.stringify(e) + "\n";
      events.push({seq, col: s.c, id: s.i, op: s.o, data: s.d, meta, at});
    }
    if (out) {
      // пакет у журналі — все або нічого: обірваний запис (диск заповнився) обрізаємо, інакше після перезапуску застосувалась би частина пакета
      const size = fs.fstatSync(this.jfd).size;
      try {
        const buf = Buffer.from(out);
        if (fs.writeSync(this.jfd, buf, 0, buf.length, size) !== buf.length) throw new Error("журнал записано не повністю");
      } catch (e) {
        this.seq -= staged.length;
        try { fs.ftruncateSync(this.jfd, size); } catch (e2) { /* ignore */ }
        throw e;
      }
      this.jLines += staged.length; this.jBytes += out.length;
    }
    for (const s of staged) this._apply(s.c, s.i, s.o, s.d);
    this._emitAll(events);
    if (this.jLines > COMPACT_LINES || this.jBytes > COMPACT_BYTES) this.compact();
    return events;
  }

  compact() {
    const tmp = this.dbFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({__v: 2, seq: this.seq, revs: Object.fromEntries(this.revs), data: this.data}));
    fs.renameSync(tmp, this.dbFile);
    fs.ftruncateSync(this.jfd, 0);
    this.jLines = 0; this.jBytes = 0;
  }

  snapshot() { return {__v: 2, seq: this.seq, data: clone(this.data)}; }

  replaceAll(snap) {
    if (!snap || !isObj(snap.data)) throw httpErr(400, "Некоректна резервна копія");
    this.data = snap.data;
    this.seq = Math.max(this.seq, snap.seq || 0) + 1;
    for (const k of this.revs.keys()) this.revs.set(k, this.seq);
    for (const k of Object.keys(this.data)) { const pid = projectOf(k, null); if (pid) this.revs.set(pid, this.seq); }
    for (const id of Object.keys(this.data.projects || {})) this.revs.set(id, this.seq);
    this.ring = []; this.ringFloor = this.seq;
    this.compact();
    this.emit("reset");
  }

  close() {
    if (this.readOnly || this.jfd == null) return;
    try { this.compact(); } catch (e) { /* зміни збережено у журналі */ }
    finally { fs.closeSync(this.jfd); this.jfd = null; }
  }
}

/* ======================= SQLite ======================= */
function loadSqlite() {
  // node:sqlite ще позначений експериментальним: прибираємо лише це попередження
  const orig = process.emitWarning;
  process.emitWarning = function (w, ...a) { if (String(w && w.message || w).includes("SQLite")) return; return orig.call(process, w, ...a); };
  try { return require("node:sqlite"); } catch (e) { return null; } finally { process.emitWarning = orig; }
}

class SqliteStore extends BaseStore {
  constructor(dir, seedFile, sqlite) {
    super();
    this.kind = "sqlite";
    this.dir = dir;
    fs.mkdirSync(dir, {recursive: true});
    this.file = path.join(dir, "studio.db");
    this.db = new sqlite.DatabaseSync(this.file);
    this.sqlite = sqlite;
    try {
      this._initialize(seedFile);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  _initialize(seedFile) {
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS docs(col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(col, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS revs(pid TEXT PRIMARY KEY, seq INTEGER NOT NULL) WITHOUT ROWID;`);
    const q = s => this.db.prepare(s);
    this.q = {
      get: q("SELECT data FROM docs WHERE col = ? AND id = ?"),
      list: q("SELECT id, data FROM docs WHERE col = ? ORDER BY id"),
      listN: q("SELECT id, data FROM docs WHERE col = ? ORDER BY id LIMIT ?"),
      count: q("SELECT count(*) AS n FROM docs WHERE col = ?"),
      put: q("INSERT INTO docs(col, id, data) VALUES(?, ?, ?) ON CONFLICT(col, id) DO UPDATE SET data = excluded.data"),
      del: q("DELETE FROM docs WHERE col = ? AND id = ?"),
      cols: q("SELECT DISTINCT col FROM docs"),
      colsOf: q("SELECT DISTINCT col FROM docs WHERE col = ? OR (col >= ? AND col < ?)"),
      all: q("SELECT col, id, data FROM docs"),
      meta: q("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
      rev: q("INSERT INTO revs(pid, seq) VALUES(?, ?) ON CONFLICT(pid) DO UPDATE SET seq = excluded.seq")
    };
    this.cache = new Map(); // ключ -> {v, b}: LRU (порядок вставки Map) з лімітом байтів
    this.cacheBytes = 0;
    const m = q("SELECT v FROM meta WHERE k = 'seq'").get();
    this.seq = m ? +m.v : 0;
    for (const r of q("SELECT pid, seq FROM revs").all()) this.revs.set(r.pid, r.seq);
    // перенесення даних завершене лише тоді, коли в тій самій транзакції записано init=done;
    // якщо перший запуск обірвався, наступний повторить перенос, а не почне з порожньої бази
    const init = q("SELECT v FROM meta WHERE k = 'init'").get();
    if (!init) {
      if (q("SELECT count(*) AS n FROM docs").get().n > 0) this.q.meta.run("init", "done"); // база з ранньої версії без позначки
      else this._migrate(seedFile);
    }
    this.ringFloor = this.seq;
  }

  /** Перший запуск: переносимо дані зі старого db.json/журналу або з seed.json */
  _migrate(seedFile) {
    const hasJson = fs.existsSync(path.join(this.dir, "db.json")) || fs.existsSync(path.join(this.dir, "journal.ndjson"));
    let src = null;
    if (hasJson) { const js = new JsonStore(this.dir, null, {readOnly: true}); src = {data: js.data, seq: js.seq}; }
    else if (seedFile && fs.existsSync(seedFile)) { const b = JSON.parse(fs.readFileSync(seedFile, "utf8")); src = b.__v === 2 ? {data: b.data || {}, seq: b.seq || 0} : {data: b, seq: 0}; this.seeded = true; }
    if (!src) { this.q.meta.run("init", "done"); return; }
    this._bulk(src.data, src.seq);
    if (hasJson) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      for (const f of ["db.json", "journal.ndjson"]) { const p = path.join(this.dir, f); if (fs.existsSync(p)) fs.renameSync(p, p + ".migrated-" + stamp); }
      this.migrated = true;
    }
  }
  _bulk(data, seq) {
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM docs; DELETE FROM revs;");
      for (const [col, docs] of Object.entries(data || {})) {
        if (!isObj(docs)) continue;
        for (const [id, d] of Object.entries(docs)) if (isObj(d)) this.q.put.run(col, id, JSON.stringify(d));
      }
      this.seq = Math.max(this.seq, seq || 0);
      this.q.meta.run("seq", String(this.seq));
      this.q.meta.run("init", "done");
      this.revs.clear();
      for (const col of Object.keys(data || {})) { const pid = projectOf(col, null); if (pid) { this.revs.set(pid, this.seq); this.q.rev.run(pid, this.seq); } }
      for (const id of Object.keys((data && data.projects) || {})) { this.revs.set(id, this.seq); this.q.rev.run(id, this.seq); }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    this.cache.clear(); this.cacheBytes = 0; this._hand = null;
  }
  /** Кеш розібраних документів: до CACHE_BYTES загалом, документи понад CACHE_DOC не кешуються
      (інакше одне читання версій проєкту тримало б у пам'яті сотні МБ). Витіснення — «годинник» (CLOCK, наближений LRU):
      звернення лише ставить позначку h, без перестановки в Map (delete+set того самого ключа в V8 деградує квадратично) */
  _cacheSet(k, v, bytes) {
    const old = this.cache.get(k);
    if (bytes > CACHE_DOC) { if (old) { this.cache.delete(k); this.cacheBytes -= old.b; } return; }
    if (old) { this.cacheBytes += bytes - old.b; old.v = v; old.b = bytes; old.h = 1; }
    else { this.cache.set(k, {v, b: bytes, h: 0}); this.cacheBytes += bytes; }
    if (this.cacheBytes > CACHE_BYTES) this._evict();
  }
  _evict() {
    while (this.cacheBytes > CACHE_BYTES && this.cache.size) {
      let n = this._hand && this._hand.next();
      if (!n || n.done) { this._hand = this.cache.entries(); n = this._hand.next(); if (n.done) break; }
      const [k, e] = n.value;
      if (e.h) { e.h = 0; continue; } // другий шанс
      this.cache.delete(k); this.cacheBytes -= e.b;
    }
  }
  get(col, id) {
    const k = col + "\0" + id;
    const e = this.cache.get(k);
    if (e) { e.h = 1; return e.v; }
    const r = this.q.get.get(col, id);
    const v = r ? JSON.parse(r.data) : undefined;
    this._cacheSet(k, v, r ? r.data.length + k.length : 32 + k.length);
    return v;
  }
  list(col, limit) {
    const rows = limit ? this.q.listN.all(col, limit) : this.q.list.all(col);
    return rows.map(r => {
      const k = col + "\0" + r.id;
      const e = this.cache.get(k); let v = e && e.v;
      if (v === undefined) { v = JSON.parse(r.data); this._cacheSet(k, v, r.data.length + k.length); }
      return {id: r.id, data: v};
    });
  }
  count(col) { return this.q.count.get(col).n; }
  cols() { return this.q.cols.all().map(r => r.col); }
  colsOfProject(pid) { const p = "projects/" + pid; return this.q.colsOf.all(p, p + "/", p + "0").map(r => r.col); }

  applyOps(ops, meta) {
    const staged = this._stage(ops);
    if (!staged.length) return [];
    const events = [];
    const at = now();
    let seq = this.seq;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const revs = new Map();
      for (const s of staged) {
        seq++;
        if (s.o === "del") this.q.del.run(s.c, s.i); else this.q.put.run(s.c, s.i, s.json || JSON.stringify(s.d));
        const pid = projectOf(s.c, s.i); if (pid && !(meta && meta.norev)) revs.set(pid, seq);
        events.push({seq, col: s.c, id: s.i, op: s.o, data: s.d, meta, at});
      }
      for (const [pid, r] of revs) this.q.rev.run(pid, r);
      this.q.meta.run("seq", String(seq));
      this.db.exec("COMMIT");
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch (e2) { /* ignore */ }
      throw e;
    }
    this.seq = seq;
    for (const s of staged) { const k = s.c + "\0" + s.i; if (s.o === "del") { const e = this.cache.get(k); if (e) { this.cache.delete(k); this.cacheBytes -= e.b; } } else this._cacheSet(k, s.d, (s.json ? s.json.length : CACHE_DOC + 1) + k.length); }
    this._emitAll(events);
    return events;
  }

  rawRows(col) { return this.q.list.all(col).map(r => [r.id, r.data]); }
  /** Потоковий знімок: окреме з'єднання лише для читання в транзакції (WAL дає узгоджений знімок, поки сервер пише далі);
      рядки йдуть як є, без JSON.parse, з паузою кожні every рядків */
  async *dumpJson(every = 2000) {
    let rd = null;
    try { rd = new this.sqlite.DatabaseSync(this.file, {readOnly: true}); rd.exec("PRAGMA busy_timeout=5000; BEGIN"); } catch (e) { try { rd && rd.close(); } catch (e2) { /* ignore */ } rd = null; }
    const seq = this.seq; // зчитано синхронно разом із початком транзакції: між ними записів не було
    try {
      const st = (rd || this.db).prepare("SELECT col, id, data FROM docs ORDER BY col, id");
      let buf = `{"__v":2,"seq":${seq},"data":{`, col = null, first = true, n = 0;
      // без окремого з'єднання (старий Node) — читаємо все одразу, як раніше: пауза посеред читання основного з'єднання небезпечна
      for (const r of rd && st.iterate ? st.iterate() : st.all()) {
        if (r.col !== col) { buf += (col === null ? "" : "},") + JSON.stringify(r.col) + ":{"; col = r.col; first = true; }
        buf += (first ? "" : ",") + JSON.stringify(r.id) + ":" + r.data; first = false;
        if (++n % every === 0) { yield buf; buf = ""; await new Promise(r => setImmediate(r)); }
      }
      yield buf + (col === null ? "" : "}") + "}}";
    } finally { if (rd) { try { rd.exec("COMMIT"); } catch (e) { /* ignore */ } try { rd.close(); } catch (e) { /* ignore */ } } }
  }
  snapshot() {
    const data = {};
    for (const r of this.q.all.all()) (data[r.col] = data[r.col] || {})[r.id] = JSON.parse(r.data);
    return {__v: 2, seq: this.seq, data};
  }
  replaceAll(snap) {
    if (!snap || !isObj(snap.data)) throw httpErr(400, "Некоректна резервна копія");
    const seq = Math.max(this.seq, snap.seq || 0) + 1;
    this._bulk(snap.data, seq);
    this.ring = []; this.ringFloor = this.seq;
    this.emit("reset");
  }
  compact() { try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch (e) { /* ignore */ } }
  close() { try { this.compact(); this.db.close(); } catch (e) { /* ignore */ } }
}

/** Відкрити сховище: STORE=sqlite|json; типово SQLite, якщо Node його має */
function openStore(dir, seedFile, env = {}) {
  const want = String(env.STORE || "").toLowerCase();
  if (want !== "json") {
    const sqlite = loadSqlite();
    if (sqlite) return new SqliteStore(dir, seedFile, sqlite);
    if (want === "sqlite") throw new Error("STORE=sqlite потребує Node.js 22.5 або новішого");
  }
  return new JsonStore(dir, seedFile);
}

/** Зворотна сумісність: new Store(dir, seed) відкриває JSON-сховище */
const Store = JsonStore;

module.exports = {Store, JsonStore, SqliteStore, openStore, projectOf};

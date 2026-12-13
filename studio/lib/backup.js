"use strict";
/*
 * Резервні копії: щодня о BACKUP_HOUR (за замовчуванням 03:00 за часом сервера).
 *   - локально в DATA_DIR/backups (останні BACKUP_KEEP, за замовчуванням 14)
 *   - у S3-сумісне сховище (S3_*), і/або HTTP PUT на BACKUP_WEBHOOK_URL (WebDAV, presigned URL)
 * Копія = gzip-JSON {db, auth}. Вкладення (files/) копіюються в S3 окремо, якщо BACKUP_FILES=1.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const https = require("https");
const http = require("http");
const {S3} = require("./s3");
const {Readable} = require("stream");
const {pipeline} = require("stream/promises");
const crypto = require("crypto");
const {now, httpErr, isObj, readJsonSafe, writeJsonAtomic} = require("./util");
const {ROLES} = require("./auth");

const OIDC_LOGIN = l => /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/.test(l) && l.length <= 254;
/* Записи, які міст із вікі дзеркалить у користувачів студії (server/src/studio.ts, mirror): без пароля, логін — пошта вікі.
   Вони є в кожній копії після першого запиту з вікі, тож перевірка має приймати їх, а не відхиляти всю копію. */
const BRIDGE_PROVIDER = "wikirazom";
const BRIDGE_LOGIN = l => /^[^\s<>"]{1,254}$/.test(l);

const TRASH_DAYS = 30;
/* Віддалена відправка, що не вдалася, повторюється тієї ж доби: кожні 15 хв, усього REMOTE_TRIES спроб (разом із першою) */
const REMOTE_RETRY_MS = 15 * 60e3, REMOTE_TRIES = 8;
const remoteErrors = failed => Object.entries(failed).map(([t, m]) => (t === "s3" ? "S3: " : "Webhook: ") + m);

class Backups {
  constructor({dir, store, auth, files, env = process.env, log = console}) {
    this.dir = path.join(dir, "backups");
    this.store = store; this.auth = auth; this.files = files; this.env = env; this.log = log;
    this.keep = Math.max(1, Math.floor(+env.BACKUP_KEEP) || 14);
    this.hour = env.BACKUP_HOUR === "off" ? -1 : +(env.BACKUP_HOUR || 3);
    this.s3 = S3.fromEnv(env);
    this.webhook = env.BACKUP_WEBHOOK_URL || "";
    this.withFiles = env.BACKUP_FILES === "1";
    this.state = {last: null, lastError: null, remote: null, pendingRemote: null};
    this.ticking = false;
    this.stateFile = path.join(this.dir, "state.json");
    fs.mkdirSync(this.dir, {recursive: true});
    try { const st = readJsonSafe(this.stateFile, {}); if (isObj(st.data)) this.state = {...this.state, ...st.data}; } catch (e) { /* немає стану */ }
    this.timer = null;
  }

  start() {
    // кошик: проєкти, що лежать там понад 30 днів (за часом сервера), видаляються остаточно — незалежно від клієнтів
    try { this.purgeTrash(); } catch (e) { this.log.error("[trash]", e.message); }
    this.trashTimer = setInterval(() => { try { this.purgeTrash(); } catch (e) { this.log.error("[trash]", e.message); } }, 3600e3);
    this.trashTimer.unref();
    if (this.hour < 0) return;
    this.timer = setInterval(() => this.tick().catch(e => this.log.error("[backup]", e.message)), 60e3);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); clearInterval(this.trashTimer); }
  purgeTrash(t = now()) {
    const gone = [];
    for (const d of this.store.list("projects")) {
      const at = +d.data.deletedAt;
      if (!d.data.deletedAt || !Number.isFinite(at) || t - at <= TRASH_DAYS * 864e5) continue;
      this.store.delete("projects", d.id, {by: "system"}); this.store.purgeProject(d.id, {by: "system"});
      if (this.files) this.files.purgeProject(d.id);
      this.auth.revokeProject(d.id);
      gone.push(d.id);
    }
    if (gone.length) this.log.log(`[trash] остаточно видалено з кошика: ${gone.join(", ")}`);
    return gone;
  }
  async tick() {
    // один прохід за раз: планова копія й повтор відправки не перекриваються (копія може тривати довше за хвилину)
    if (this.ticking) return;
    this.ticking = true;
    try {
      const d = new Date();
      const today = d.toISOString().slice(0, 10);
      const p = this.state.pendingRemote;
      if (p && Date.now() >= (+p.nextAt || 0)) await this.retryRemote(today);
      if (d.getHours() === this.hour && (!this.state.last || this.state.last.slice(0, 10) !== today)) await this.run("scheduled");
    } finally { this.ticking = false; }
  }

  bundle() {
    return {kind: "studio-backup", version: 2, createdAt: new Date().toISOString(), db: this.store.snapshot(), auth: {users: this.auth.db.users, tokens: this.auth.db.tokens}};
  }
  /** Та сама копія, але JSON-текстом частинами (без розбору документів і без блокування сервера) */
  async *chunks() {
    yield `{"kind":"studio-backup","version":2,"createdAt":${JSON.stringify(new Date().toISOString())},"db":`;
    yield* this.store.dumpJson();
    yield `,"auth":${JSON.stringify({users: this.auth.db.users, tokens: this.auth.db.tokens})}}`;
  }
  list() {
    return fs.readdirSync(this.dir).filter(f => /^studio-\d{8}-\d{6}.*\.json\.gz$/.test(f)).sort().reverse()
      .map(f => ({name: f, size: fs.statSync(path.join(this.dir, f)).size, at: fs.statSync(path.join(this.dir, f)).mtime.toISOString()}));
  }
  pathOf(name) {
    if (!/^studio-[\w.\-]+\.json\.gz$/.test(name)) throw httpErr(400, "Некоректне ім'я копії");
    const p = path.join(this.dir, name);
    if (!fs.existsSync(p)) throw httpErr(404, "Копію не знайдено");
    return p;
  }

  async run(reason = "manual") {
    // мілісекунди й випадковий суфікс: дві копії в одну секунду (ручна + «перед відновленням») не перезапишуть одна одну
    const iso = new Date().toISOString(), stamp = iso.replace(/[-:]|\.\d{3}Z/g, "").replace("T", "-");
    const name = `studio-${stamp}-${iso.slice(20, 23)}-${crypto.randomBytes(2).toString("hex")}.json.gz`;
    const file = path.join(this.dir, name), tmp = file + ".tmp";
    try { await pipeline(Readable.from(this.chunks(), {objectMode: false}), zlib.createGzip({level: 6}), fs.createWriteStream(tmp, {mode: 0o600})); }
    catch (e) { try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ } throw e; }
    fs.renameSync(tmp, file);
    const size = fs.statSync(file).size;
    for (const old of this.list().slice(this.keep)) { try { fs.unlinkSync(path.join(this.dir, old.name)); } catch (e) { /* ignore */ } }
    const result = {name, size, reason, at: new Date().toISOString(), remote: []};
    const failed = await this.pushRemote(name, file, ["s3", "webhook"], result);
    const errors = remoteErrors(failed);
    // що не відправлено, повторюється тієї ж доби (tick); решта цілей уже позначена як успішна в remote
    this.state = {...this.state, last: result.at, lastName: name, lastError: errors.length ? errors.join("; ") : null, remote: result.remote,
      pendingRemote: errors.length ? {name, at: result.at, targets: Object.keys(failed), tries: 1, nextAt: Date.now() + REMOTE_RETRY_MS} : null};
    this.saveState();
    if (errors.length) this.log.error("[backup] помилки відправки:", errors.join("; "));
    else this.log.log(`[backup] ${name} (${(size / 1024).toFixed(0)} КБ)${result.remote.length ? " → " + result.remote.join(", ") : ""}`);
    result.errors = errors;
    return result;
  }

  saveState() {
    try { writeJsonAtomic(this.stateFile, this.state); } catch (e) { this.log.error("[backup] не вдалося зберегти state.json:", e.message); }
  }

  /** Надсилає файл копії у вибрані віддалені цілі; повертає {ціль: помилка} для тих, що не вдалися */
  async pushRemote(name, file, targets, result) {
    let data = null; const body = () => data || (data = fs.readFileSync(file)); // з диска — лише для S3/вебхука
    const failed = {};
    if (targets.includes("s3") && this.s3) {
      try { await this.s3.put(name, body(), "application/gzip"); result.remote.push("s3"); if (this.withFiles) result.filesUploaded = await this.uploadFiles(); }
      catch (e) { failed.s3 = e.message; }
    }
    if (targets.includes("webhook") && this.webhook) {
      try { await this.putUrl(this.webhook.replace(/\{name\}/g, name), body()); result.remote.push("webhook"); }
      catch (e) { failed.webhook = e.message; }
    }
    return failed;
  }

  /** Повтор віддаленої відправки тієї самої копії: лише за день копії, не більше REMOTE_TRIES спроб разом із першою */
  async retryRemote(today) {
    const p = this.state.pendingRemote;
    const ok = isObj(p) && Array.isArray(p.targets) && /^studio-[\w.\-]+\.json\.gz$/.test(String(p.name));
    const file = ok ? path.join(this.dir, p.name) : null;
    const why = !ok ? "запис повтору пошкоджено" : String(p.at).slice(0, 10) !== today ? "день копії минув" : !fs.existsSync(file) ? "файл копії видалено" : p.tries >= REMOTE_TRIES ? "спроби вичерпано" : null;
    if (why) {
      this.log.error(`[backup] віддалену відправку не повторено (${why})${ok ? ": " + p.name : ""}`);
      this.state = {...this.state, pendingRemote: null}; this.saveState();
      return;
    }
    const result = {remote: []};
    const failed = await this.pushRemote(p.name, file, p.targets, result);
    const errors = remoteErrors(failed);
    this.state = {...this.state,
      remote: [...new Set([...(this.state.remote || []), ...result.remote])],
      lastError: errors.length ? errors.join("; ") : null,
      pendingRemote: errors.length ? {...p, targets: Object.keys(failed), tries: p.tries + 1, nextAt: Date.now() + REMOTE_RETRY_MS} : null};
    this.saveState();
    if (errors.length) this.log.error(`[backup] повтор ${p.tries + 1}/${REMOTE_TRIES} не вдався:`, errors.join("; "));
    else this.log.log(`[backup] ${p.name} надіслано з повтору${result.remote.length ? " → " + result.remote.join(", ") : ""}`);
  }

  async uploadFiles() {
    if (!this.files) return 0;
    let n = 0; const synced = this.state.synced || {};
    for (const pid of fs.existsSync(this.files.dir) ? fs.readdirSync(this.files.dir) : []) {
      for (const fid of fs.readdirSync(path.join(this.files.dir, pid))) {
        const key = `files/${pid}/${fid}`;
        if (synced[key]) continue;
        await this.s3.put(key, fs.readFileSync(path.join(this.files.dir, pid, fid)));
        synced[key] = 1; n++;
      }
    }
    this.state.synced = synced;
    return n;
  }

  putUrl(url, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const headers = {"content-type": "application/gzip", "content-length": body.length};
      if (this.env.BACKUP_WEBHOOK_AUTH) headers.authorization = this.env.BACKUP_WEBHOOK_AUTH;
      const req = (u.protocol === "http:" ? http : https).request({method: "PUT", hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers, timeout: 60000}, res => {
        res.resume();
        res.on("end", () => (res.statusCode < 300 ? resolve() : reject(new Error("HTTP " + res.statusCode))));
      });
      req.on("timeout", () => req.destroy(new Error("час очікування вичерпано")));
      req.on("error", reject);
      req.end(body);
    });
  }

  status() {
    return {schedule: this.hour < 0 ? "вимкнено" : `щодня о ${String(this.hour).padStart(2, "0")}:00`, keep: this.keep, s3: !!this.s3, webhook: !!this.webhook, files: this.withFiles, ...this.state, backups: this.list()};
  }

  /** Відновлення з вмісту копії (розпакований bundle) */
  /** Перевірка вмісту копії ДО будь-яких змін: зіпсований запис користувача інакше ламав би вхід усім (500 на кожен логін) */
  static check(bundle) {
    if (!bundle || bundle.kind !== "studio-backup" || !isObj(bundle.db) || !isObj(bundle.db.data)) throw httpErr(400, "Це не файл резервної копії Студії схем");
    const bad = why => httpErr(400, "Пошкоджена резервна копія: " + why);
    if (bundle.auth === undefined || bundle.auth === null) return;
    if (!isObj(bundle.auth)) throw bad("розділ auth");
    const {users, tokens} = bundle.auth;
    if (users !== undefined && !isObj(users)) throw bad("users");
    if (tokens !== undefined && !isObj(tokens)) throw bad("tokens");
    const seen = new Set();
    for (const [k, u] of Object.entries(users || {})) {
      if (!isObj(u) || u.id !== k) throw bad(`користувач ${k}`);
      const oidc = u.provider === "oidc", bridge = u.provider === BRIDGE_PROVIDER;
      if (typeof u.login !== "string" || !(oidc ? OIDC_LOGIN(u.login) : bridge ? BRIDGE_LOGIN(u.login) : /^[A-Za-z0-9_.@\-]{2,60}$/.test(u.login))) throw bad(`логін користувача ${k}`);
      if (!ROLES.includes(u.role)) throw bad(`роль користувача ${u.login}`);
      if (!oidc && !bridge && !(isObj(u.pass) && typeof u.pass.salt === "string" && typeof u.pass.hash === "string")) throw bad(`пароль користувача ${u.login}`);
      if (!(u.access === undefined || u.access === null || u.access === "all" || (Array.isArray(u.access) && u.access.every(x => typeof x === "string")))) throw bad(`доступ користувача ${u.login}`);
      // запис із вікі входить лише через вікі (пароля в ньому немає), тож його логін не конфліктує з логінами студії
      if (bridge) continue;
      const l = u.login.toLowerCase(); if (seen.has(l)) throw bad(`логін ${u.login} повторюється`); seen.add(l);
    }
    for (const [k, t] of Object.entries(tokens || {})) {
      if (!isObj(t) || typeof t.id !== "string" || t.id !== k || typeof t.hash !== "string" || !["read", "write"].includes(t.scope)) throw bad(`токен ${k}`);
      if (!(t.projects === undefined || t.projects === null || (Array.isArray(t.projects) && t.projects.every(x => typeof x === "string")))) throw bad(`проєкти токена ${k}`);
    }
    if (users && !Object.values(users).some(u => u.role === "admin" && !u.disabled)) throw httpErr(400, "У копії немає жодного активного адміністратора: відновлення заблокувало б вхід");
  }
  async restore(bundle) {
    Backups.check(bundle);
    // поки робиться копія «перед відновленням» і замінюються дані, запис заборонено (інакше зміни тихо пропали б)
    this.restoring = true;
    try {
      try { await this.run("before-restore"); } catch (e) { throw httpErr(500, "Не вдалося зробити копію перед відновленням: " + e.message); }
      this.store.replaceAll(bundle.db);
      if (bundle.auth) {
        this.auth.db.users = bundle.auth.users || this.auth.db.users;
        this.auth.db.tokens = bundle.auth.tokens || this.auth.db.tokens;
        for (const [k, sess] of Object.entries(this.auth.db.sessions)) if (!this.auth.db.users[sess.uid]) delete this.auth.db.sessions[k];
        this.auth.basicCache.clear(); this.auth.rev++;
        this.auth.saveNow();
      }
      if (this.files && this.files.reconcile) this.files.reconcile();
    } finally { this.restoring = false; }
  }
}

module.exports = {Backups, REMOTE_TRIES, REMOTE_RETRY_MS};

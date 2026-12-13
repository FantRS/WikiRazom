"use strict";
/*
 * Користувачі, ролі, сесії, API-токени, обмеження запитів.
 * Ролі: viewer (перегляд), editor (редагування), admin (усе + керування).
 * Доступ до проєктів: "all" або список id проєктів.
 */
const path = require("path");
const crypto = require("crypto");
const {promisify} = require("util");
const scryptRaw = promisify(crypto.scrypt);
/* scrypt дорогий (≈50 мс CPU і 16 МБ пам'яті): не більше 2 одночасно і 32 у черзі, решта — 429.
   Інакше потік спроб входу забирає весь пул libuv і справжні користувачі чекають секундами */
const SCRYPT_MAX = 2, SCRYPT_QUEUE = 32;
let scryptBusy = 0; const scryptWait = [];
async function scrypt(...a) {
  if (scryptBusy >= SCRYPT_MAX) {
    if (scryptWait.length >= SCRYPT_QUEUE) throw httpErr(429, "Забагато спроб, спробуйте пізніше", "rate_limited");
    await new Promise(r => scryptWait.push(r));
  } else scryptBusy++;
  try { return await scryptRaw(...a); } finally { const next = scryptWait.shift(); if (next) next(); else scryptBusy--; }
}
const {httpErr, projectOf, sha256, safeEq, now, uid, colorOf, isObj, readJsonSafe, writeJsonAtomic} = require("./util");

const ROLES = ["viewer", "editor", "admin"];
const SESSION_DAYS = 30;
const COOKIE = "studio_sid";

async function hashPassword(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString("hex");
  const key = await scrypt(pw, salt, 64, {N: 16384, r: 8, p: 1});
  return {salt, hash: key.toString("hex")};
}
async function checkPassword(pw, rec) {
  if (!rec || !rec.pass) return false;
  const key = await scrypt(String(pw), rec.pass.salt, 64, {N: 16384, r: 8, p: 1});
  return safeEq(key.toString("hex"), rec.pass.hash);
}

class Auth {
  constructor(dir, opts = {}) {
    this.file = path.join(dir, "auth.json");
    this.opts = opts;
    this.db = {users: {}, tokens: {}, sessions: {}};
    const st = readJsonSafe(this.file, null);
    // зіпсований auth.json без цілої копії: краще не стартувати, ніж стартувати «без користувачів» (будь-хто став би адміністратором)
    if (st.corrupt) throw new Error(`auth.json пошкоджено і резервної копії auth.json.bak немає. Файл збережено як ${st.corruptFile}: відновіть його вручну або з резервної копії`);
    if (st.restored) console.error(`[auth] auth.json пошкоджено: відновлено з auth.json.bak (пошкоджений файл — ${st.corruptFile})`);
    if (st.data) this.db = {users: {}, tokens: {}, sessions: {}, ...st.data};
    this.saveTimer = null;
    this.rev = 1;               // змінюється при будь-якій зміні користувачів/токенів: відкриті потоки перечитують права
    this.inflight = new Map();  // ключ входу -> кількість паралельних перевірок пароля
    this.fails = new Map();     // ip|login -> {n, until}
    this.acctFails = new Map(); // login -> {n, first, until}: блокування облікового запису незалежно від IP
    this.basicCache = new Map(); // sha(header) -> {uid, exp}
    this.buckets = new Map();   // principal key -> {tokens, t}
    this.envTokens = (opts.envTokens || []).map(t => sha256(t));
    this.pruneSessions();
  }

  save() {
    clearTimeout(this.saveTimer);
    this.rev = (this.rev || 0) + 1;
    this.saveTimer = setTimeout(() => { try { this.saveNow(); } catch (e) { console.error("[auth] не вдалося зберегти auth.json:", e.message); } }, 200);
  }
  saveNow() {
    clearTimeout(this.saveTimer);
    writeJsonAtomic(this.file, this.db);
  }
  pruneSessions() {
    const t = now();
    for (const [k, s] of Object.entries(this.db.sessions)) if (s.exp < t) delete this.db.sessions[k];
  }

  /* ---------- users ---------- */
  hasUsers() { return Object.keys(this.db.users).length > 0; }
  publicUser(u) {
    return {id: u.id, login: u.login, name: u.name, role: u.role, access: u.access || "all", color: colorOf(u.id), disabled: !!u.disabled, createdAt: u.createdAt, provider: u.provider || "password"};
  }
  listUsers() { return Object.values(this.db.users).map(u => this.publicUser(u)); }
  /** Довідник імен: користувачі й агенти (API-токени), щоб показувати авторів коментарів і курсори агентів */
  directory(p) {
    // агентів (токени) і користувачів видно лише тим, хто має з ними спільний проєкт: так імена не розкриваються стороннім
    const open = !p || p.role === "admin" || p.access === "all";
    const overlaps = list => p.access instanceof Set && list.some(x => p.access.has(x));
    const sees = t => open || !t.projects || overlaps(t.projects);
    const seesUser = u => open || u.id === p.id || !Array.isArray(u.access) || overlaps(u.access);
    return Object.values(this.db.users).filter(u => !u.disabled && seesUser(u)).map(u => ({id: u.id, name: u.name, color: colorOf(u.id)}))
      .concat(Object.values(this.db.tokens).filter(sees).map(t => ({id: t.id, name: t.name, color: "#7c3aed", agent: true})), this.envTokens.length ? [{id: "env", name: "Агент", color: "#7c3aed", agent: true}] : []);
  }
  findByLogin(login) {
    const l = String(login || "").trim().toLowerCase();
    return Object.values(this.db.users).find(u => u && typeof u.login === "string" && u.login.toLowerCase() === l);
  }
  validateLogin(login) {
    if (!/^[A-Za-z0-9_.@\-]{2,60}$/.test(login || "")) throw httpErr(400, "Логін: 2–60 символів (літери, цифри, . _ - @)");
  }
  validatePassword(pw) {
    if (typeof pw !== "string" || pw.length < 8) throw httpErr(400, "Пароль має містити щонайменше 8 символів");
    if (pw.length > 200) throw httpErr(400, "Пароль задовгий");
  }
  async createUser({login, name, password, role = "editor", access = "all", provider, onlyIfEmpty}) {
    // логін OIDC — це пошта як є (з «+», довша за 60 символів), а не логін для входу паролем
    if (provider === "oidc") { if (typeof login !== "string" || login.length > 254 || !/^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/.test(login)) throw httpErr(400, "Некоректна адреса пошти"); }
    else this.validateLogin(login);
    if (!ROLES.includes(role)) throw httpErr(400, "Невідома роль");
    if (this.findByLogin(login)) throw httpErr(409, "Користувач з таким логіном уже є");
    const u = {id: uid("u_", 8), login: String(login).trim(), name: String(name || login).trim().slice(0, 60), role, access: this.normAccess(access), createdAt: now()};
    if (provider) u.provider = provider;
    else { this.validatePassword(password); u.pass = await hashPassword(password); }
    // після асинхронного хешування перевіряємо ще раз: паралельні запити не повинні створити дублікати
    if (this.findByLogin(login)) throw httpErr(409, "Користувач з таким логіном уже є");
    if (onlyIfEmpty && this.hasUsers()) throw httpErr(409, "Адміністратора вже створено");
    this.db.users[u.id] = u;
    this.save();
    return u;
  }
  normAccess(a) {
    if (a === "all" || a == null) return "all";
    if (Array.isArray(a)) return [...new Set(a.map(String))].slice(0, 500);
    throw httpErr(400, "Некоректний доступ до проєктів");
  }
  async updateUser(id, patch) {
    const u = this.db.users[id]; if (!u) throw httpErr(404, "Користувача не знайдено");
    if (patch.name != null) u.name = String(patch.name).trim().slice(0, 60) || u.name;
    if (patch.role != null) {
      if (!ROLES.includes(patch.role)) throw httpErr(400, "Невідома роль");
      if (u.role === "admin" && patch.role !== "admin" && this.adminCount() <= 1) throw httpErr(409, "Не можна забрати роль в останнього адміністратора");
      u.role = patch.role;
    }
    if (patch.access !== undefined) u.access = this.normAccess(patch.access);
    if (patch.disabled != null) {
      if (patch.disabled && u.role === "admin" && this.adminCount() <= 1) throw httpErr(409, "Не можна вимкнути останнього адміністратора");
      u.disabled = !!patch.disabled;
      if (u.disabled) this.revokeSessions(id);
    }
    if (patch.password) { this.validatePassword(patch.password); u.pass = await hashPassword(patch.password); this.revokeSessions(id); }
    this.basicCache.clear();
    this.save();
    return u;
  }
  adminCount() { return Object.values(this.db.users).filter(u => u.role === "admin" && !u.disabled).length; }
  deleteUser(id) {
    const u = this.db.users[id]; if (!u) throw httpErr(404, "Користувача не знайдено");
    if (u.role === "admin" && this.adminCount() <= 1) throw httpErr(409, "Не можна видалити останнього адміністратора");
    delete this.db.users[id]; this.revokeSessions(id); this.basicCache.clear(); this.save();
  }
  /** Проєкт видалено: його id не повинен лишатися в правах користувачів і токенів (інакше новий проєкт з тим самим id успадкує доступ) */
  revokeProject(pid) {
    let changed = false;
    for (const u of Object.values(this.db.users)) if (Array.isArray(u.access) && u.access.includes(pid)) { u.access = u.access.filter(x => x !== pid); changed = true; }
    for (const t of Object.values(this.db.tokens)) if (Array.isArray(t.projects) && t.projects.includes(pid)) { t.projects = t.projects.filter(x => x !== pid); changed = true; }
    if (changed) this.save();
  }
  grantAccess(user, pid) {
    const u = this.db.users[user.id];
    if (u && Array.isArray(u.access) && !u.access.includes(pid)) { u.access.push(pid); this.save(); }
    if (user.kind === "token") {
      const t = this.db.tokens[user.tokenId];
      if (t && Array.isArray(t.projects) && !t.projects.includes(pid)) { t.projects.push(pid); this.save(); }
    }
    if (user.access instanceof Set) user.access.add(pid);
  }

  /* ---------- sessions ---------- */
  newSession(userId) {
    const sid = crypto.randomBytes(32).toString("base64url");
    this.db.sessions[sha256(sid)] = {uid: userId, exp: now() + SESSION_DAYS * 864e5, at: now()};
    this.save();
    return sid;
  }
  revokeSessions(userId) {
    for (const [k, s] of Object.entries(this.db.sessions)) if (s.uid === userId) delete this.db.sessions[k];
    this.save();
  }
  endSession(sid) { delete this.db.sessions[sha256(sid)]; this.save(); }
  sessionUser(sid) {
    if (!sid) return null;
    const k = sha256(sid); const s = this.db.sessions[k];
    if (!s) return null;
    if (s.exp < now()) { delete this.db.sessions[k]; return null; }
    const u = this.db.users[s.uid];
    if (!u || u.disabled) return null;
    return u;
  }
  cookieHeader(sid, secure, clear) {
    const parts = [`${COOKIE}=${clear ? "" : sid}`, "Path=/", "HttpOnly", "SameSite=Lax"];
    parts.push(clear ? "Max-Age=0" : `Max-Age=${SESSION_DAYS * 86400}`);
    if (secure) parts.push("Secure");
    return parts.join("; ");
  }

  /* ---------- login rate limit ---------- */
  checkLock(key) {
    const f = this.fails.get(key);
    if (f && f.until > now()) throw httpErr(429, `Забагато невдалих спроб. Спробуйте через ${Math.ceil((f.until - now()) / 1000)} с`, "rate_limited");
  }
  fail(key) {
    const t = now(), f = this.fails.get(key) || {n: 0, until: 0, last: t};
    if (t - f.last > 15 * 60e3 && f.until < t) f.n = 0; // давні помилки «згасають»
    f.n++; f.last = t;
    if (f.n >= 5) { f.until = t + Math.min(15 * 60e3, 30e3 * 2 ** (f.n - 5)); }
    this.fails.set(key, f);
    if (this.fails.size > 5000) { // витісняємо найстаріші, а не скидаємо всі блокування
      for (const [k, v] of this.fails) { if (v.until < t) this.fails.delete(k); if (this.fails.size <= 4000) break; }
      for (const k of this.fails.keys()) { if (this.fails.size <= 4000) break; this.fails.delete(k); }
    }
  }
  clearFails(key) { this.fails.delete(key); }
  /** 20 невдалих спроб за 15 хв на один логін (з будь-яких адрес) — вхід у цей обліковий запис призупиняється на 15 хв */
  checkAcct(login) {
    const f = this.acctFails.get(login), t = now(), n = f && t - f.first <= 15 * 60e3 ? f.n : 0;
    // спроби, що саме перевіряються, теж рахуються: пачка паралельних запитів не проскочить понад ліміт
    if ((f && f.until > t) || n + (this.inflight.get(login) || 0) >= 20) throw httpErr(429, "Забагато спроб, спробуйте пізніше", "rate_limited");
  }
  failAcct(login) {
    const t = now(); let f = this.acctFails.get(login);
    if (!f || t - f.first > 15 * 60e3) f = {n: 0, first: t, until: 0};
    if (++f.n >= 20) f.until = t + 15 * 60e3;
    this.acctFails.set(login, f);
    if (this.acctFails.size > 5000) for (const [k, v] of this.acctFails) { if (this.acctFails.size <= 4000) break; if (v.until < t) this.acctFails.delete(k); }
  }

  async login(login, password, ip) {
    const lc = String(login).trim().toLowerCase(), key = `${ip}|${lc}`, all = `${ip}|*`, acct = `acct|${lc}`;
    this.checkLock(key); this.checkLock(all); this.checkAcct(acct);
    // не більше 4 паралельних перевірок пароля на ключ: інакше блокування можна обійти пачкою одночасних запитів
    if ((this.inflight.get(key) || 0) >= 4 || (this.inflight.get(all) || 0) >= 8) throw httpErr(429, "Забагато одночасних спроб входу. Спробуйте за кілька секунд", "rate_limited");
    for (const k of [key, all, acct]) this.inflight.set(k, (this.inflight.get(k) || 0) + 1);
    try {
      const u = this.findByLogin(login);
      const ok = u && !u.disabled && await checkPassword(password, u);
      if (!ok) {
        // вирівнюємо час відповіді; коли пул scrypt зайнятий — просто чекаємо: потік входів під неіснуючими логінами не має витісняти справжніх користувачів
        if (!u) { if (scryptBusy < SCRYPT_MAX) await hashPassword("x".repeat(8)); else await new Promise(r => setTimeout(r, 40 + Math.random() * 30)); }
        this.fail(key); this.fail(all); this.failAcct(acct);
        throw httpErr(401, "Невірний логін або пароль");
      }
      this.clearFails(key); this.clearFails(all); this.acctFails.delete(acct);
      return u;
    } finally {
      for (const k of [key, all, acct]) { const n = (this.inflight.get(k) || 1) - 1; if (n > 0) this.inflight.set(k, n); else this.inflight.delete(k); }
    }
  }

  /* ---------- API tokens ---------- */
  listTokens() {
    return Object.values(this.db.tokens).map(t => ({id: t.id, name: t.name, prefix: t.prefix, scope: t.scope, projects: t.projects || null, createdAt: t.createdAt, createdBy: t.createdBy, lastUsedAt: t.lastUsedAt || null, expiresAt: t.expiresAt || null, rate: t.rate || null}));
  }
  createToken({name, scope = "read", projects = null, expiresAt = null, rate = null, createdBy}) {
    if (!["read", "write"].includes(scope)) throw httpErr(400, "scope має бути read або write");
    const raw = "sk_studio_" + crypto.randomBytes(24).toString("base64url");
    let exp = null;
    if (expiresAt) { exp = typeof expiresAt === "string" && !/^\d+$/.test(expiresAt) ? Date.parse(expiresAt) : +expiresAt; if (!Number.isFinite(exp) || exp <= now()) throw httpErr(400, "Некоректний або минулий термін дії токена"); }
    const t = {id: uid("t_", 6), name: String(name || "Токен").slice(0, 60), hash: sha256(raw), prefix: raw.slice(0, 14) + "…", scope, projects: Array.isArray(projects) ? projects.map(String) : null, createdAt: now(), createdBy, expiresAt: exp, rate: rate ? Math.max(1, Math.min(6000, +rate)) : null};
    this.db.tokens[t.id] = t; this.save();
    return {token: raw, info: this.listTokens().find(x => x.id === t.id)};
  }
  deleteToken(id) { if (!this.db.tokens[id]) throw httpErr(404, "Токен не знайдено"); delete this.db.tokens[id]; this.save(); }
  /** Актуальний принципал для відкритого потоку або null, якщо користувача/токена вже немає чи його вимкнено */
  refresh(p) {
    if (p.rev === this.rev) return p;
    if (p.kind === "user") {
      // потік, відкритий за cookie-сесією, живе не довше за сесію: вихід або зміна пароля закривають його
      if (p.sid && !this.db.sessions[p.sid]) return null;
      const u = this.db.users[p.id]; return u && !u.disabled ? {...this.userPrincipal(u), ...(p.sid ? {sid: p.sid} : {})} : null;
    }
    if (p.tokenId === "env") return p;
    const t = this.db.tokens[p.tokenId];
    if (!t || (t.expiresAt && t.expiresAt < now())) return null;
    return {kind: "token", id: t.id, tokenId: t.id, name: p.name, role: t.scope === "read" ? "viewer" : "editor", access: t.projects ? new Set(t.projects) : "all", scope: t.scope, rate: t.rate, rev: this.rev};
  }
  tokenPrincipal(raw) {
    const h = sha256(raw);
    if (this.envTokens.some(x => safeEq(x, h))) return {kind: "token", id: "env", tokenId: "env", name: "API_TOKENS (env)", role: "editor", access: "all", scope: "write", rev: this.rev};
    const t = Object.values(this.db.tokens).find(x => safeEq(x.hash, h));
    if (!t) return null;
    if (t.expiresAt && t.expiresAt < now()) return null;
    if (!t.lastUsedAt || now() - t.lastUsedAt > 60e3) { t.lastUsedAt = now(); this.save(); }
    return {kind: "token", id: t.id, tokenId: t.id, name: "токен «" + t.name + "»", role: t.scope === "read" ? "viewer" : "editor", access: t.projects ? new Set(t.projects) : "all", scope: t.scope, rate: t.rate, rev: this.rev};
  }

  /* ---------- principals ---------- */
  userPrincipal(u) {
    return {kind: "user", id: u.id, name: u.name, login: u.login, role: u.role, access: u.access === "all" || !u.access ? "all" : new Set(u.access), rev: this.rev};
  }
  /** Визначає, хто робить запит: cookie-сесія, Bearer-токен або Basic-логін */
  async authenticate(req, cookies) {
    const h = req.headers.authorization || "";
    if (h.startsWith("Bearer ")) {
      const p = this.tokenPrincipal(h.slice(7).trim());
      if (!p) throw httpErr(401, "Недійсний токен");
      return p;
    }
    if (h.startsWith("Basic ")) {
      const key = sha256(h);
      const c = this.basicCache.get(key);
      if (c && c.exp > now() && this.db.users[c.uid] && !this.db.users[c.uid].disabled) return this.userPrincipal(this.db.users[c.uid]);
      const raw = Buffer.from(h.slice(6), "base64").toString("utf8"); const i = raw.indexOf(":");
      const u = await this.login(raw.slice(0, i), raw.slice(i + 1), req.ip || "-");
      this.basicCache.set(key, {uid: u.id, exp: now() + 60e3});
      if (this.basicCache.size > 200) this.basicCache.clear();
      return this.userPrincipal(u);
    }
    const u = this.sessionUser(cookies[COOKIE]);
    return u ? {...this.userPrincipal(u), sid: sha256(cookies[COOKIE])} : null;
  }

  /* ---------- permissions ---------- */
  hasAccess(p, pid) { return p.role === "admin" || p.access === "all" || (p.access instanceof Set && p.access.has(pid)); }
  can(p, action, col, id) {
    if (!p) return false;
    if (p.role === "admin") return true;
    const write = action === "write";
    if (write && p.role === "viewer") return false;
    // шаблони спільні для користувачів (які саме видно — вирішує templateVisible); токен з обмеженим доступом їх не бачить
    if (col === "templates") return p.kind === "token" ? p.access === "all" : true;
    if (col === "projects" && !id && !write) return true;
    const pid = projectOf(col, id);
    if (pid) return this.hasAccess(p, pid);
    return false;
  }
  /** Шаблон може містити знімок чужого проєкту: обмеженим користувачам видно лише власні й позначені адміністратором як спільні */
  templateVisible(p, d) {
    if (!p) return false;
    if (p.role === "admin" || p.access === "all") return true;
    return !!d && (d.by === p.id || d.shared === true);
  }
  /** Чи може створити НОВИЙ проєкт */
  canCreateProject(p) { return p && p.role !== "viewer"; }
  /** Запис у конкретний проєкт; mode: "write" | "propose" | "comment". WikiRazom підміняє цей метод правами просторів */
  canWriteProject(p, pid, mode = "write") { void mode; return !!p && (p.role === "admin" || (p.role !== "viewer" && this.hasAccess(p, pid))); }

  /** Ліміт запитів (запитів на хвилину) */
  rateOk(p, ip) {
    const key = p ? p.kind + ":" + p.id : "ip:" + ip;
    const limit = (p && p.rate) || (p && p.kind === "token" ? 240 : 1200);
    const t = now();
    let b = this.buckets.get(key);
    if (!b) { b = {tokens: limit, t}; this.buckets.set(key, b); }
    b.tokens = Math.min(limit, b.tokens + (t - b.t) * limit / 60000); b.t = t;
    if (this.buckets.size > 5000) this.buckets.clear();
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

module.exports = {Auth, ROLES, COOKIE, hashPassword, checkPassword};

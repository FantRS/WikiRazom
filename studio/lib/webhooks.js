"use strict";
/*
 * Вебхуки: сервер сам повідомляє агентів і зовнішні системи про зміни.
 * Події групуються (до 2 с) і надсилаються POST-запитом з підписом HMAC-SHA256:
 *   X-Studio-Event: diagram | comment | proposal | changeset | project
 *   X-Studio-Signature: sha256=<hex hmac(secret, тіло)>
 * Налаштування — у DATA_DIR/webhooks.json (керує адміністратор).
 */
const path = require("path");
const http = require("http");
const https = require("https");
const dns = require("dns").promises;
const net = require("net");
const crypto = require("crypto");
const {httpErr, uid, now, projectOf, isObj, readJsonSafe, writeJsonAtomic} = require("./util");

const EVENTS = ["diagram", "comment", "proposal", "changeset", "project"];
const kindOf = col => {
  if (col === "projects") return "project";
  const k = col.split("/").pop();
  return {nodes: "diagram", edges: "diagram", comments: "comment", proposals: "proposal", changesets: "changeset"}[k] || null;
};
/** Адреса у внутрішній мережі? IPv4, IPv6 і IPv4, вкладені в IPv6 (::ffff:7f00:1, 64:ff9b::…) */
function privateIp(ip) {
  ip = String(ip).replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(ip)) { const [a, b] = ip.split(".").map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; }
  if (!net.isIPv6(ip)) return true;
  // розгортаємо до 8 груп
  let [head, tail] = ip.includes("::") ? ip.split("::") : [ip, null];
  let groups = head ? head.split(":") : [];
  let tg = tail != null ? (tail ? tail.split(":") : []) : [];
  const v4 = g => { const last = g[g.length - 1]; if (last && last.includes(".")) { const p = last.split(".").map(Number); g.splice(g.length - 1, 1, ((p[0] << 8) | p[1]).toString(16), ((p[2] << 8) | p[3]).toString(16)); } };
  v4(groups); v4(tg);
  if (tail != null) groups = [...groups, ...Array(8 - groups.length - tg.length).fill("0"), ...tg];
  const n = groups.map(g => parseInt(g || "0", 16));
  const embedded = () => [n[6] >> 8, n[6] & 255, n[7] >> 8, n[7] & 255].join(".");
  if (n.slice(0, 7).every(x => x === 0) && n[7] <= 1) return true;                      // :: і ::1
  if (n.slice(0, 5).every(x => x === 0) && n[5] === 0xffff) return privateIp(embedded()); // ::ffff:a.b.c.d
  if (n[0] === 0x64 && n[1] === 0xff9b) return privateIp(embedded());                     // NAT64
  if (n.slice(0, 6).every(x => x === 0)) return privateIp(embedded());                    // ::a.b.c.d (застаріле)
  return (n[0] & 0xfe00) === 0xfc00 || (n[0] & 0xffc0) === 0xfe80 || (n[0] & 0xff00) === 0xff00;
}

class Webhooks {
  constructor({dir, store, auth, env = {}, log = console, publicUrl = ""}) {
    this.file = path.join(dir, "webhooks.json");
    this.store = store; this.auth = auth; this.log = log; this.publicUrl = publicUrl;
    this.allowPrivate = env.WEBHOOK_ALLOW_PRIVATE === "1";
    this.hooks = [];
    let st = {data: null}; try { st = readJsonSafe(this.file, null); } catch (e) { st = {data: null, corrupt: true}; }
    this.hooks = isObj(st.data) && Array.isArray(st.data.hooks) ? st.data.hooks : [];
    // зіпсований файл без цілої копії: вебхуки (і їхні секрети) не перезаписуємо порожнім списком — лише читання, доки адміністратор не відновить файл
    this.readOnly = !!st.corrupt;
    if (st.corrupt) log.error(`[webhooks] webhooks.json пошкоджено, копії немає (файл збережено як ${st.corruptFile}). Зміни вебхуків вимкнено до відновлення`);
    else if (st.restored) log.error(`[webhooks] webhooks.json пошкоджено: відновлено з webhooks.json.bak`);
    this.pending = new Map(); // hookId|pid -> {hook, pid, changes: []}
    this.timer = null;
    this.onChange = ev => this.collect(ev);
    store.on("change", this.onChange);
  }
  writable() { if (this.readOnly) throw httpErr(503, "Файл вебхуків пошкоджено: зміни вимкнено. Відновіть webhooks.json (див. журнал сервера) і перезапустіть сервер", "webhooks_corrupt"); }
  save() { this.writable(); writeJsonAtomic(this.file, JSON.stringify({hooks: this.hooks}, null, 1)); }
  pub(h) { return {id: h.id, url: h.url, events: h.events, projects: h.projects || null, ignoreBy: h.ignoreBy || [], active: h.active !== false, createdAt: h.createdAt, last: h.last || null, secretSet: !!h.secret}; }
  list() { return this.hooks.map(h => this.pub(h)); }
  validate(b, old) {
    const h = {...(old || {})};
    if (b.url !== undefined) {
      let u; try { u = new URL(String(b.url)); } catch (e) { throw httpErr(400, "Некоректна адреса вебхука"); }
      if (!["http:", "https:"].includes(u.protocol)) throw httpErr(400, "Вебхук має бути http(s)://");
      h.url = u.toString();
    }
    if (!h.url) throw httpErr(400, "Потрібна адреса вебхука");
    if (b.events !== undefined) { const ev = [].concat(b.events).filter(e => EVENTS.includes(e)); if (!ev.length) throw httpErr(400, "Оберіть події: " + EVENTS.join(", ")); h.events = ev; }
    if (!h.events) h.events = ["diagram", "comment", "proposal"];
    if (b.projects !== undefined) h.projects = Array.isArray(b.projects) && b.projects.length ? b.projects.map(String).slice(0, 200) : null;
    if (b.ignoreBy !== undefined) h.ignoreBy = [].concat(b.ignoreBy || []).map(String).slice(0, 20);
    if (b.active !== undefined) h.active = !!b.active;
    return h;
  }
  create(b) {
    this.writable();
    const h = this.validate(b || {});
    h.id = uid("wh_", 5); h.secret = "whsec_" + crypto.randomBytes(24).toString("base64url"); h.createdAt = now();
    this.hooks.push(h); this.save();
    return {...this.pub(h), secret: h.secret};
  }
  update(id, b) {
    this.writable();
    const i = this.hooks.findIndex(h => h.id === id); if (i < 0) throw httpErr(404, "Вебхук не знайдено");
    this.hooks[i] = this.validate(b || {}, this.hooks[i]);
    let secret;
    if (b && b.rotateSecret) { this.hooks[i].secret = secret = "whsec_" + crypto.randomBytes(24).toString("base64url"); }
    this.save();
    return {...this.pub(this.hooks[i]), ...(secret ? {secret} : {})};
  }
  remove(id) { this.writable(); const n = this.hooks.length; this.hooks = this.hooks.filter(h => h.id !== id); if (n === this.hooks.length) throw httpErr(404, "Вебхук не знайдено"); this.save(); }

  collect(ev) {
    if (!this.hooks.length) return;
    const kind = kindOf(ev.col), pid = projectOf(ev.col, ev.id);
    if (!kind || !pid) return;
    const by = ev.meta && ev.meta.by;
    if (by === "system") return;
    for (const h of this.hooks) {
      if (h.active === false || !h.events.includes(kind)) continue;
      if (h.projects && !h.projects.includes(pid)) continue;
      if (by && (h.ignoreBy || []).includes(by)) continue;
      const k = h.id + "|" + pid;
      if (!this.pending.has(k)) this.pending.set(k, {hook: h.id, pid, changes: [], kinds: new Set()});
      const b = this.pending.get(k);
      if (b.changes.length < 500) {
        const c = {seq: ev.seq, kind, id: ev.id, op: ev.op === "del" ? "delete" : "set", by: by || null};
        if (ev.data && kind === "comment") Object.assign(c, {text: String(ev.data.text || "").slice(0, 2000), node: ev.data.node || null, resolved: !!ev.data.resolved});
        if (ev.data && kind === "diagram" && ev.col.endsWith("/nodes")) Object.assign(c, {text: String(ev.data.text || "").slice(0, 200), status: ev.data.status || null, type: ev.data.type});
        if (ev.data && kind === "proposal") Object.assign(c, {status: ev.data.status, summary: ev.data.summary});
        if (ev.data && kind === "changeset") Object.assign(c, {summary: ev.data.summary, name: ev.data.name, reverted: !!ev.data.reverted});
        b.changes.push(c);
      }
      b.kinds.add(kind);
    }
    if (this.pending.size && !this.timer) { this.timer = setTimeout(() => this.flush(), 2000); if (this.timer.unref) this.timer.unref(); }
  }
  flush() {
    this.timer = null;
    const batches = [...this.pending.values()]; this.pending.clear();
    for (const b of batches) {
      const h = this.hooks.find(x => x.id === b.hook); if (!h) continue;
      const proj = this.store.get("projects", b.pid) || {};
      const dir = new Map(this.auth.directory().map(u => [u.id, u.name]));
      for (const c of b.changes) if (c.by) c.byName = dir.get(c.by) || null;
      const body = {event: [...b.kinds].length === 1 ? [...b.kinds][0] : "mixed", events: [...b.kinds], project: {id: b.pid, name: proj.name || null, url: this.publicUrl ? `${this.publicUrl}/#p-${b.pid}` : null}, rev: this.store.revOf(b.pid), at: new Date().toISOString(), changes: b.changes};
      this.deliver(h, body).catch(() => {});
    }
  }
  async checkTarget(url) {
    if (this.allowPrivate) return;
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const addrs = net.isIP(host) ? [{address: host}] : await dns.lookup(host, {all: true});
    if (addrs.some(a => privateIp(a.address))) throw new Error("адреса у внутрішній мережі заборонена (WEBHOOK_ALLOW_PRIVATE=1, щоб дозволити)");
  }
  post(h, body, event) {
    const payload = Buffer.from(JSON.stringify(body));
    const sig = "sha256=" + crypto.createHmac("sha256", h.secret).update(payload).digest("hex");
    // v2: підпис охоплює час і id доставки — отримувач відкидає повтори (той самий id) і запити, старші за 5 хвилин.
    // Старий X-Studio-Signature (лише тіло) лишається для сумісності з уже налаштованими отримувачами
    const ts = String(Math.floor(Date.now() / 1000)), delivery = uid("d_", 6);
    const sig2 = "sha256=" + crypto.createHmac("sha256", h.secret).update(`${ts}.${delivery}.`).update(payload).digest("hex");
    const u = new URL(h.url);
    // адресу перевіряємо саме під час з'єднання (власний lookup): підміна DNS між перевіркою і запитом не допоможе
    const lookup = (host, opts, cb) => require("dns").lookup(host, opts, (err, addr, fam) => {
      if (err) return cb(err);
      const list = Array.isArray(addr) ? addr : [{address: addr, family: fam}];
      if (!this.allowPrivate && list.some(a => privateIp(a.address))) return cb(new Error("адреса у внутрішній мережі заборонена (WEBHOOK_ALLOW_PRIVATE=1, щоб дозволити)"));
      cb(null, addr, fam);
    });
    return new Promise((resolve, reject) => {
      const req = (u.protocol === "http:" ? http : https).request({method: "POST", hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port || undefined, path: u.pathname + u.search, timeout: 10000, lookup,
        headers: {"content-type": "application/json", "content-length": payload.length, "user-agent": "studio-schem-webhook/2", "x-studio-event": event, "x-studio-delivery": delivery, "x-studio-timestamp": ts, "x-studio-signature": sig, "x-studio-signature-v2": sig2}}, res => {
        res.resume(); res.on("end", () => res.statusCode < 300 ? resolve(res.statusCode) : reject(new Error("HTTP " + res.statusCode)));
      });
      req.on("timeout", () => req.destroy(new Error("час очікування вичерпано")));
      req.on("error", reject);
      req.end(payload);
    });
  }
  async deliver(h, body, tries = [0, 2000, 10000, 30000]) {
    let err;
    for (const wait of tries) {
      if (wait) await new Promise(r => { const t = setTimeout(r, wait); if (t.unref) t.unref(); });
      try {
        await this.checkTarget(h.url);
        const code = await this.post(h, body, body.event);
        h.last = {at: now(), ok: true, status: code}; this.saveQuiet();
        return {ok: true, status: code};
      } catch (e) { err = e; if (/внутрішній мережі/.test(e.message)) break; }
    }
    h.last = {at: now(), ok: false, error: String(err && err.message || err).slice(0, 200)}; this.saveQuiet();
    this.log.error && this.log.error("[studio] вебхук", h.url, h.last.error);
    return {ok: false, error: h.last.error};
  }
  saveQuiet() { try { this.save(); } catch (e) { /* ignore */ } }
  async test(id) {
    const h = this.hooks.find(x => x.id === id); if (!h) throw httpErr(404, "Вебхук не знайдено");
    return this.deliver(h, {event: "ping", events: ["ping"], project: null, at: new Date().toISOString(), changes: []}, [0]);
  }
  close() { clearTimeout(this.timer); this.store.off("change", this.onChange); }
}

module.exports = {Webhooks, EVENTS, privateIp};

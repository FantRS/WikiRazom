"use strict";
/*
 * Щотижневий дайджест: прострочені й найближчі задачі, відкриті питання, коментарі без відповіді, зміни за тиждень.
 * Канали: Telegram (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID), пошта (SMTP_*, DIGEST_TO), вебхук (DIGEST_WEBHOOK_URL, формат Slack/Mattermost {text}).
 * Розклад і вмикання — у Налаштуваннях (зберігається в settings.json).
 */
const path = require("path");
const https = require("https");
const http = require("http");
const {sendMail} = require("./smtp");
const {now, isObj, readJsonSafe, writeJsonAtomic} = require("./util");

const DAYS = ["неділя", "понеділок", "вівторок", "середа", "четвер", "п'ятниця", "субота"];
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const first = t => String(t || "").split("\n")[0].trim().slice(0, 90);
const dmy = d => d.split("-").reverse().join(".");

function build(store, auth, {since, baseUrl} = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const users = Object.fromEntries(auth.directory().map(u => [u.id, u.name]));
  const sections = [];
  const totals = {overdue: 0, soon: 0, questions: 0, comments: 0, changes: 0};
  for (const {id: pid, data: p} of store.list("projects")) {
    if (p.deletedAt) continue;
    const nodes = store.list(`projects/${pid}/nodes`);
    const overdue = [], due = [], questions = [];
    for (const {id, data: n} of nodes) {
      if (n.task && !n.task.done) {
        const item = `${first(n.text)}${n.task.who ? " — " + n.task.who : ""}${n.task.due ? " (до " + dmy(n.task.due) + ")" : ""}`;
        if (n.task.due && n.task.due < today) overdue.push(item);
        else if (n.task.due && n.task.due <= soon) due.push(item);
      }
      if (n.type === "question" && n.status !== "done" && n.status !== "rejected") questions.push(first(n.text));
    }
    const comments = store.list(`projects/${pid}/comments`).filter(c => !c.data.resolved).length;
    // журнал, перенесений із claude.ai, може лежати одним документом logring/ring {e:{id:запис}} (див. 33-history-compare.js у клієнті)
    const ring = (store.get(`projects/${pid}/logring`, "ring") || {}).e, seen = new Set();
    const log = [...Object.entries(ring && typeof ring === "object" ? ring : {}).map(([id, data]) => ({id, data})), ...store.list(`projects/${pid}/log`)]
      .filter(l => !seen.has(l.id) && seen.add(l.id)).map(l => l.data).filter(l => l && typeof l.at === "number" && (!since || l.at > since));
    const changes = log.reduce((s, l) => s + (l.add || 0) + (l.mod || 0) + (l.del || 0), 0);
    const authors = [...new Set(log.map(l => users[l.by]).filter(Boolean))];
    if (!(overdue.length || due.length || questions.length || comments || changes)) continue;
    totals.overdue += overdue.length; totals.soon += due.length; totals.questions += questions.length; totals.comments += comments; totals.changes += changes;
    sections.push({pid, name: p.name || pid, overdue, due, questions, comments, changes, authors, url: baseUrl ? `${baseUrl}/#p-${pid}` : null});
  }
  const title = `Студія схем: тижневий дайджест (${dmy(today)})`;
  const lines = [title, ""];
  if (!sections.length) lines.push("За цей період нічого не потребує уваги.");
  for (const s of sections) {
    lines.push(`■ ${s.name}${s.url ? "\n  " + s.url : ""}`);
    if (s.overdue.length) lines.push(`  ⚠ Прострочені задачі (${s.overdue.length}):`, ...s.overdue.map(x => "   • " + x));
    if (s.due.length) lines.push(`  ⏰ Найближчі 7 днів (${s.due.length}):`, ...s.due.map(x => "   • " + x));
    if (s.questions.length) lines.push(`  ? Відкриті питання (${s.questions.length}):`, ...s.questions.slice(0, 8).map(x => "   • " + x), ...(s.questions.length > 8 ? [`   … ще ${s.questions.length - 8}`] : []));
    if (s.comments) lines.push(`  💬 Коментарів без відповіді: ${s.comments}`);
    if (s.changes) lines.push(`  ✎ Змін у схемі: ${s.changes}${s.authors.length ? " (" + s.authors.join(", ") + ")" : ""}`);
    lines.push("");
  }
  if (sections.length) lines.push(`Разом: прострочено ${totals.overdue}, найближчі ${totals.soon}, питань ${totals.questions}, коментарів ${totals.comments}, змін ${totals.changes}.`);
  const text = lines.join("\n").trim();
  const html = `<div style="font:14px/1.5 system-ui,sans-serif;color:#101828"><h2 style="margin:0 0 12px">${esc(title)}</h2>` +
    (sections.length ? sections.map(s => `<h3 style="margin:16px 0 4px">${s.url ? `<a href="${esc(s.url)}">${esc(s.name)}</a>` : esc(s.name)}</h3>` +
      [[s.overdue, "⚠ Прострочені задачі"], [s.due, "⏰ Найближчі 7 днів"], [s.questions.slice(0, 8), "Відкриті питання"]].filter(([a]) => a.length).map(([a, h]) => `<div><b>${h} (${a.length})</b><ul style="margin:4px 0">${a.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>`).join("") +
      (s.comments ? `<div>💬 Коментарів без відповіді: <b>${s.comments}</b></div>` : "") + (s.changes ? `<div>✎ Змін у схемі: <b>${s.changes}</b>${s.authors.length ? " (" + esc(s.authors.join(", ")) + ")" : ""}</div>` : "")).join("") : "<p>За цей період нічого не потребує уваги.</p>") + "</div>";
  return {title, text, html, sections, totals};
}

function postJson(url, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const buf = Buffer.from(JSON.stringify(body));
    const req = (u.protocol === "http:" ? http : https).request({method: "POST", hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: {"content-type": "application/json", "content-length": buf.length}, timeout: 20000}, res => {
      const chunks = []; res.on("data", c => chunks.push(c));
      res.on("end", () => (res.statusCode < 300 ? resolve(Buffer.concat(chunks).toString()) : reject(new Error(`HTTP ${res.statusCode}: ${Buffer.concat(chunks).toString().slice(0, 200)}`))));
    });
    req.on("timeout", () => req.destroy(new Error("час очікування вичерпано")));
    req.on("error", reject);
    req.end(buf);
  });
}

class Digest {
  constructor({dir, store, auth, env = process.env, log = console}) {
    this.store = store; this.auth = auth; this.env = env; this.log = log;
    this.file = path.join(dir, "settings.json");
    this.settings = {enabled: false, day: 1, hour: 9, lastSent: null};
    try { const st = readJsonSafe(this.file, {}); if (isObj(st.data) && isObj(st.data.digest)) this.settings = {...this.settings, ...st.data.digest}; } catch (e) { /* не прочитався */ }
    this.baseUrl = (env.PUBLIC_URL || "").replace(/\/+$/, "");
    this.timer = null;
  }
  channels() {
    const e = this.env;
    return {
      telegram: !!(e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID),
      email: !!(e.SMTP_HOST && e.DIGEST_TO),
      webhook: !!e.DIGEST_WEBHOOK_URL
    };
  }
  status() { return {...this.settings, channels: this.channels(), baseUrl: this.baseUrl || null}; }
  update(patch) {
    const s = this.settings;
    if (patch.enabled != null) s.enabled = !!patch.enabled;
    if (patch.day != null) s.day = Math.max(0, Math.min(6, +patch.day | 0));
    if (patch.hour != null) s.hour = Math.max(0, Math.min(23, +patch.hour | 0));
    this.persist();
    return this.status();
  }
  persist() {
    let cur = {}; try { const st = readJsonSafe(this.file, {}); if (isObj(st.data)) cur = st.data; } catch (e) { /* не прочитався */ }
    writeJsonAtomic(this.file, {...cur, digest: this.settings}, 0o644);
  }
  start() { this.timer = setInterval(() => this.tick().catch(e => this.log.error("[digest]", e.message)), 60e3); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
  async tick() {
    const s = this.settings; const d = new Date();
    if (!s.enabled || d.getDay() !== s.day || d.getHours() !== s.hour) return;
    const day = d.toISOString().slice(0, 10);
    if (this.sending || this.attemptDay === day || (s.lastSent && new Date(s.lastSent).toISOString().slice(0, 10) === day)) return;
    this.attemptDay = day; this.sending = true; // одна спроба на добу: якщо канали впали, не повторюємо щохвилини
    try { await this.send(); } finally { this.sending = false; }
  }
  preview() { return build(this.store, this.auth, {since: this.settings.lastSent ? new Date(this.settings.lastSent).getTime() : now() - 7 * 864e5, baseUrl: this.baseUrl}); }
  async send() {
    const d = this.preview(); const e = this.env; const results = {}; const ch = this.channels();
    if (ch.telegram) {
      try {
        const api = e.TELEGRAM_API || "https://api.telegram.org";
        for (let i = 0; i < d.text.length; i += 3900) await postJson(`${api}/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`, {chat_id: e.TELEGRAM_CHAT_ID, text: d.text.slice(i, i + 3900), disable_web_page_preview: true});
        results.telegram = "ok";
      } catch (err) { results.telegram = "помилка: " + err.message.replace(e.TELEGRAM_BOT_TOKEN, "***"); }
    }
    if (ch.email) {
      try {
        await sendMail({host: e.SMTP_HOST, port: e.SMTP_PORT ? +e.SMTP_PORT : undefined, secure: ({tls: "tls", 1: "tls", true: "tls", starttls: "starttls", none: "none", 0: "none", false: "none"})[String(e.SMTP_SECURE || "").toLowerCase()] || (e.SMTP_PORT === "465" ? "tls" : "starttls"), user: e.SMTP_USER, pass: e.SMTP_PASS, from: e.SMTP_FROM || e.SMTP_USER},
          {to: e.DIGEST_TO, subject: d.title, text: d.text, html: d.html});
        results.email = "ok";
      } catch (err) { results.email = "помилка: " + err.message; }
    }
    if (ch.webhook) {
      try { await postJson(e.DIGEST_WEBHOOK_URL, {text: d.text}); results.webhook = "ok"; }
      catch (err) { results.webhook = "помилка: " + err.message; }
    }
    if (!Object.keys(results).length) { const err = new Error("Не налаштовано жодного каналу (Telegram, пошта або вебхук)"); err.status = 400; throw err; }
    if (Object.values(results).some(v => v === "ok")) { this.settings.lastSent = new Date().toISOString(); this.persist(); }
    return {results, digest: d.text};
  }
}

module.exports = {Digest, build, DAYS};

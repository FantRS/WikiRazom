"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const {createApp} = require("../app");

async function startApp(env = {}, scanFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
  const quiet = {log() {}, error() {}};
  const app = createApp({scanFile, dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off", STORE: process.env.STORE || "", ...env}, log: quiet});
  await app.init();
  await new Promise(r => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const api = makeClient(base);
  return {app, dir, base, api, async stop() { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); }};
}

// У Windows одночасне відкриття сотень TCP-з’єднань до тестового сервера іноді повертає
// ECONNREFUSED ще до обробки HTTP. Обмежуємо тільки паралелізм локального тестового клієнта.
const pending = [];
let slots = 48;
async function localFetch(url, options) {
  if (process.platform !== "win32") return fetch(url, options);
  if (slots > 0) slots--;
  else await new Promise(resolve => pending.push(resolve));
  try { return await fetch(url, options); }
  finally {
    const resume = pending.shift();
    if (resume) resume();
    else slots++;
  }
}

/** Клієнт з власною «скринькою» cookie */
function makeClient(base) {
  const jar = {};
  const call = async (method, p, body, {token, basic, headers = {}, raw} = {}) => {
    const h = {...headers};
    const ck = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (ck) h.cookie = ck;
    if (token) h.authorization = "Bearer " + token;
    if (basic) h.authorization = "Basic " + Buffer.from(basic).toString("base64");
    let payload = body;
    if (body !== undefined && !raw && !Buffer.isBuffer(body)) { payload = JSON.stringify(body); h["content-type"] = "application/json"; }
    const res = await localFetch(base + p, {method, headers: h, body: payload, redirect: "manual"});
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) { const [kv] = c.split(";"); const i = kv.indexOf("="); const v = kv.slice(i + 1); if (v) jar[kv.slice(0, i)] = v; else delete jar[kv.slice(0, i)]; }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) { /* не JSON */ }
    return {status: res.status, json, text, headers: res.headers};
  };
  return {call, jar, get: (p, o) => call("GET", p, undefined, o), post: (p, b, o) => call("POST", p, b, o), put: (p, b, o) => call("PUT", p, b, o), patch: (p, b, o) => call("PATCH", p, b, o), del: (p, o) => call("DELETE", p, undefined, o), base};
}

async function setupAdmin(t, extra = {}) {
  const r = await t.api.post("/api/auth/setup", {login: "admin", name: "Адмін", password: "Adm1n-Pass!", ...extra});
  if (r.status !== 200) throw new Error("setup failed " + r.text);
  return t.api;
}

/** SSE-клієнт: збирає події */
async function openStream(base, cookie, token) {
  const ctl = new AbortController();
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch(base + "/api/stream", {headers, signal: ctl.signal});
  const events = []; let waiters = [];
  const dec = new TextDecoder(); let buf = "";
  (async () => {
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, {stream: true});
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
          if (ev && data) { const e = {event: ev[1], data: JSON.parse(data[1])}; events.push(e); waiters = waiters.filter(w => !w(e)); }
        }
      }
    } catch (e) { /* закрито */ }
  })();
  const waitFor = (pred, ms = 3000) => new Promise((resolve, reject) => {
    const hit = events.find(pred); if (hit) return resolve(hit);
    const timer = setTimeout(() => reject(new Error("Не дочекалися події")), ms);
    waiters.push(e => { if (pred(e)) { clearTimeout(timer); resolve(e); return true; } return false; });
  });
  const hello = await waitFor(e => e.event === "hello");
  return {events, waitFor, cid: hello.data.cid, close: () => ctl.abort()};
}

module.exports = {startApp, makeClient, setupAdmin, openStream};

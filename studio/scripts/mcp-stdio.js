#!/usr/bin/env node
/*
 * Міст MCP stdio -> HTTP для клієнтів, що запускають MCP-сервер як процес (Claude Desktop тощо).
 *   STUDIO_URL=https://schemes.example.com STUDIO_TOKEN=sk_studio_… node scripts/mcp-stdio.js
 * Кожен рядок JSON-RPC зі stdin пересилається на {STUDIO_URL}/mcp, відповідь пишеться в stdout.
 * Файл самодостатній: його можна скопіювати на будь-який комп'ютер з Node.js 18+.
 */
"use strict";
const url = (process.env.STUDIO_URL || "").replace(/\/+$/, "");
const token = process.env.STUDIO_TOKEN || "";
if (!url || !token) { process.stderr.write("Потрібні змінні STUDIO_URL і STUDIO_TOKEN\n"); process.exit(2); }

const out = obj => process.stdout.write(JSON.stringify(obj) + "\n");
let chain = Promise.resolve();
async function forward(line) {
  let msg; try { msg = JSON.parse(line); } catch (e) { return out({jsonrpc: "2.0", id: null, error: {code: -32700, message: "Некоректний JSON"}}); }
  const ids = [].concat(msg).filter(m => m && m.id !== undefined && m.method).map(m => m.id);
  try {
    const res = await fetch(url + "/mcp", {method: "POST", headers: {"content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token}, body: line, signal: AbortSignal.timeout(60000)});
    if (res.status === 202) return;
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch (e) { body = null; }
    if (res.ok && body) return out(body);
    const message = (body && (body.error && body.error.message || body.error)) || `HTTP ${res.status}`;
    for (const id of ids) out({jsonrpc: "2.0", id, error: {code: -32000, message: "Студія схем: " + message}});
  } catch (e) {
    for (const id of ids) out({jsonrpc: "2.0", id, error: {code: -32000, message: "Сервер Студії схем недоступний: " + e.message}});
  }
}
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", d => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) chain = chain.then(() => forward(line)); }
});
process.stdin.on("end", () => chain.then(() => process.exit(0)));

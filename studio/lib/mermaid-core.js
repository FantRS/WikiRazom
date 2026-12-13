"use strict";
/*
 * Розбір Mermaid flowchart — один для сервера (агенти, MCP, REST) і клієнта (вікно «Імпорт»).
 * build.js вбудовує цей файл у клієнт як є (без рядків "use strict" і module.exports), тож тут лише чистий JS без require.
 * Результат: {dir, nodes:[{id, type|null, text|null, zone|null}], edges:[{from, to, label, style, arrow}], zones:[{id, title, parent}], skipped}
 *   type/text = null — у тексті блок лише згаданий (без фігури чи підпису); zone — id підграфа блока (перший, де його згадано, або вкладений у нього).
 *   skipped — кількість рядків (або залишків рядків), яких розбір не зрозумів.
 */
const MERMAID_SHAPES = [["[[", "]]", "process"], ["(((", ")))", "terminal"], ["([", "])", "terminal"], ["[(", ")]", "system"], ["((", "))", "terminal"], ["{{", "}}", "question"],
  ["[/", "/]", "io"], ["[/", "\\]", "io"], ["[\\", "\\]", "io"], ["[\\", "/]", "io"], ["[", "]", "process"], ["(", ")", "terminal"], ["{", "}", "decision"], [">", "]", "process"]];
const MERMAID_TYPES = ["process", "decision", "terminal", "io", "system", "question", "note", "text", "zone"];
const MERMAID_ENT = {quot: '"', amp: "&", lt: "<", gt: ">", nbsp: " "};
function mermaidUnq(s) {
  return String(s == null ? "" : s).trim().replace(/^"([\s\S]*)"$/, "$1").replace(/^`([\s\S]*)`$/, "$1")
    .replace(/#(quot|amp|lt|gt|nbsp);/g, (m, k) => MERMAID_ENT[k]).replace(/#(\d{1,6});/g, (m, c) => { try { return String.fromCodePoint(+c); } catch (e) { return m; } })
    .replace(/<br\s*\/?>/gi, "\n").trim();
}
function parseMermaidCore(text, opts) {
  opts = opts || {};
  const src = String(text == null ? "" : text).replace(/^﻿/, ""), alias = new Map();
  // «%% id x1 = справжній-id» — так toMermaid позначає блоки, чиї id не годяться для Mermaid
  for (const m of src.matchAll(/^\s*%%\s*id\s+(\S+)\s*=\s*(\S+)\s*$/gm)) alias.set(m[1], m[2]);
  const lines = []; let cur = "", q = false;
  for (const ch of src.replace(/%%.*$/gm, "")) {
    if (ch === '"') q = !q;
    if (ch === "\n" || (ch === ";" && !q)) { lines.push(cur); cur = ""; if (ch === "\n") q = false; } else cur += ch;
  }
  lines.push(cur);
  let L = lines.map(l => l.trim().slice(0, 2000)).filter(Boolean);
  if (L[0] === "---") { const e = L.indexOf("---", 1); L = L.slice(e + 1); } // YAML-заголовок (title, config)
  const head = /^(?:graph|flowchart)\b\s*(TB|TD|BT|LR|RL)?\b/i.exec(L[0] || "");
  if (!head) return null;
  const dir = !head[1] || head[1].toUpperCase() === "TD" ? "TB" : head[1].toUpperCase();
  const real = id => alias.get(id) || id;
  const nodes = new Map(), zones = new Map(), edges = [], stack = [];
  let skipped = 0, zn = 0;
  const within = (z, y) => { for (let i = 0, c = zones.get(z); c && c.parent && i < 50; i++, c = zones.get(c.parent)) if (c.parent === y) return true; return false; };
  const NEXT = /^\s*($|[-=.~<&@]|:::|[ox][-=.])/;
  const take = s0 => {
    const s = s0.trim(), m = /^[\p{L}\p{N}_]{1,60}/u.exec(s); if (!m) return null;
    const id = real(m[0]); let rest = s.slice(m[0].length), type = null, body = null;
    for (const [o, c, t] of MERMAID_SHAPES) {
      if (!rest.startsWith(o)) continue;
      let after;
      if (rest[o.length] === '"') {
        const e = rest.indexOf('"', o.length + 1); if (e < 0) continue;
        const tt = rest.slice(e + 1).trimStart(); if (!tt.startsWith(c)) continue;
        body = rest.slice(o.length, e + 1); after = tt.slice(c.length);
      } else {
        let k = rest.indexOf(c, o.length), found = -1;
        while (k >= 0) { if (NEXT.test(rest.slice(k + c.length, k + c.length + 8))) { found = k; break; } k = rest.indexOf(c, k + 1); }
        if (found < 0) continue;
        body = rest.slice(o.length, found); after = rest.slice(found + c.length);
      }
      type = t; rest = after; break;
    }
    const cls = /^:::([\w-]+)/.exec(rest); if (cls) { if (MERMAID_TYPES.includes(cls[1]) && cls[1] !== "zone") type = cls[1]; rest = rest.slice(cls[0].length); }
    if (!zones.has(id)) {
      let n = nodes.get(id); if (!n) { n = {id, type: null, text: null, zone: null}; nodes.set(id, n); }
      if (type) n.type = type;
      if (body != null) n.text = mermaidUnq(body) || m[0];
      // як у Mermaid: блок, згаданий у кількох підграфах, лишається в першому, хіба що новий підграф вкладений у той (точніше місце)
      if (stack.length) { const z = stack[stack.length - 1]; if (!n.zone || within(z, n.zone)) n.zone = z; }
    }
    return {id, rest: rest.trim()};
  };
  // «A & B» — кілька блоків по один бік стрілки
  const takeAll = s => {
    let r = take(s); if (!r) return null; const ids = [r.id];
    while (r.rest.startsWith("&")) { const nx = take(r.rest.slice(1)); if (!nx) break; ids.push(nx.id); r = nx; }
    return {ids, rest: r.rest};
  };
  // «-- текст -->», «-. текст .->», «== текст ==>»; і звичайні «-->|текст|», «---», «-.->», «==>», «--o», «--x», «<-->», «~~~»
  const ARROW_L = /^([<ox]?)(--|==|-\.)\s+([^|\s][^|]*?)\s+(-{2,}|={2,}|\.+-+)([>ox]?)(?=[\s\p{L}\p{N}_]|$)\s*/u;
  const ARROW = /^([<ox]?)(-{2,}|={2,}|-?\.+-|~{3,})([>ox]?)(?=[\s\p{L}\p{N}_|]|$)\s*(?:\|("[^"]*"|[^|]*)\|)?\s*/u;
  for (const raw of L.slice(1)) {
    const sg = /^subgraph\s+(.+)$/i.exec(raw);
    if (sg) {
      const s = sg[1].trim(), m1 = /^([\p{L}\p{N}_]+)\s*\[([\s\S]*)\]$/u.exec(s);
      let zid, title;
      if (m1) { zid = m1[1]; title = mermaidUnq(m1[2]); }
      else if (/^[\p{L}\p{N}_]+$/u.test(s)) { zid = s; title = s; }
      else { title = mermaidUnq(s); zid = (opts.zoneId || (k => "sg" + k))(++zn); }
      zid = real(zid);
      nodes.delete(zid);
      zones.set(zid, {id: zid, title: title || zid, parent: stack.length ? stack[stack.length - 1] : null});
      stack.push(zid); continue;
    }
    if (/^end$/i.test(raw)) { stack.pop(); continue; }
    if (/^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr|title)\b/i.test(raw)) continue;
    const nn = nodes.size, ne = edges.length; // нові блоки рядка — ті, що додані після nn (Map зберігає порядок)
    let c = takeAll(raw); if (!c) { skipped++; continue; }
    let bad = false;
    while (c.rest) {
      let a = ARROW_L.exec(c.rest), lh, rh, op, label = "";
      if (a) { lh = a[1]; op = a[2] + a[4]; label = a[3]; rh = a[5]; }
      else { a = ARROW.exec(c.rest); if (!a) { bad = true; break; } lh = a[1]; op = a[2]; rh = a[3]; label = a[4] || ""; }
      const nx = takeAll(c.rest.slice(a[0].length)); if (!nx) { bad = true; break; }
      if (!op.startsWith("~")) { // «~~~» — невидимий зв'язок лише для розкладки: стрілки немає
        const rev = !!lh && !rh, arrow = lh && rh ? "both" : lh || rh ? "end" : "none", style = op.includes(".") ? "dashed" : "solid", lb = mermaidUnq(label);
        for (const f of c.ids) for (const t of nx.ids) edges.push(rev ? {from: t, to: f, label: lb, style, arrow} : {from: f, to: t, label: lb, style, arrow});
      }
      c = nx;
    }
    if (bad) { skipped++; if (edges.length === ne && nodes.size > nn) for (const id of [...nodes.keys()].slice(nn)) nodes.delete(id); } // незрозумілий рядок не лишає «блоків» зі слів
  }
  return {dir, nodes: [...nodes.values()], edges, zones: [...zones.values()], skipped};
}
module.exports = {parseMermaidCore, mermaidUnq, MERMAID_SHAPES};

/* ===================== імпорт з draw.io, Miro, Visio, Mermaid ===================== */
/* --- мінімальний читач ZIP (для .vsdx) --- */
const UNZIP_LIMIT = 50 * 1024 * 1024;
async function inflateRaw(u8, limit = UNZIP_LIMIT){
  const reader = new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), parts = []; let size = 0;
  for(;;){
    const {done, value} = await reader.read(); if(done) break;
    size += value.length; if(size > limit){ try{ await reader.cancel(); }catch(e){ /* потік уже закритий */ } throw new Error("Файл занадто великий після розпакування (понад 50 МБ)"); }
    parts.push(value);
  }
  return concatU8(parts);
}
async function unzip(ab){
  const u8 = new Uint8Array(ab), dv = new DataView(ab); let eocd = -1;
  for(let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if(dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
  if(eocd < 0) throw new Error("Це не ZIP-архів або він пошкоджений");
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true); const files = new Map(), dec = new TextDecoder();
  for(let i = 0; i < n; i++){
    if(p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    if(dv.getUint32(p + 24, true) > UNZIP_LIMIT) { p += 46 + nlen + elen + clen; continue; }
    files.set(name, async () => { if(off + 30 > u8.length) throw new Error("Архів пошкоджений"); const ln = dv.getUint16(off + 26, true), le = dv.getUint16(off + 28, true), start = off + 30 + ln + le, raw = u8.subarray(start, start + csize); return method === 0 ? raw : method === 8 ? inflateRaw(raw) : Promise.reject(new Error("Непідтримуваний метод стиснення")); });
    p += 46 + nlen + elen + clen;
  }
  return files;
}
const xmlDoc = t => new DOMParser().parseFromString(t, "text/xml");
function htmlToText(v){
  v = String(v == null ? "" : v).slice(0, 20000); if(!/<\/?[a-zA-Z][^<>]{0,200}>/.test(v) && !/&[#a-z0-9]+;/i.test(v)) return v.trim();
  const d = new DOMParser().parseFromString(v.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(div|p|li)>/gi, "\n"), "text/html");
  d.querySelectorAll("script,style").forEach(e => e.remove());
  return (d.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
}
const LIGHT_PALETTE = {blue:["#eef4ff", "#3e6fd8"], teal:["#e7f6f2", "#14897a"], green:["#edf8e9", "#3d8b2a"], amber:["#fff6de", "#c27d05"], red:["#feeceb", "#d1463a"], violet:["#f3f0ff", "#6c4fd6"], grey:["#f2f4f7", "#8993a2"]};
function nearestColor(hex){
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim()); if(!m) return null;
  const rgb = h => [0, 2, 4].map(i => parseInt(h.replace("#", "").slice(i, i + 2), 16)), t = rgb(m[1]);
  if(t.every(v => v > 245)) return null;
  let best = null, bd = 1e9;
  for(const [c, list] of Object.entries(LIGHT_PALETTE)) for(const h of list){ const r = rgb(h), d = (r[0] - t[0]) ** 2 + (r[1] - t[1]) ** 2 + (r[2] - t[2]) ** 2; if(d < bd){ bd = d; best = c; } }
  return bd < 22000 ? best : null;
}
/* --- draw.io --- */
async function parseDrawio(text){
  let doc = xmlDoc(text); if(doc.querySelector("parsererror")) throw new Error("Некоректний XML");
  let model = doc.querySelector("mxGraphModel");
  if(!model){
    const dg = doc.querySelector("diagram"); if(!dg) throw new Error("У файлі немає діаграми draw.io");
    const inner = dg.querySelector("mxGraphModel"); if(inner) model = inner;
    else {
      const raw = dg.textContent.trim(); if(!raw) throw new Error("Порожня діаграма");
      const xml = decodeURIComponent(new TextDecoder().decode(await inflateRaw(Uint8Array.from(atob(raw), c => c.charCodeAt(0)))));
      model = xmlDoc(xml).querySelector("mxGraphModel");
    }
  }
  if(!model) throw new Error("Не вдалося прочитати діаграму");
  const cells = new Map();
  for(const el of model.querySelectorAll("root > *")){
    const tag = el.tagName, c = tag === "mxCell" ? el : el.querySelector("mxCell"); if(!c) continue;
    const g = c.querySelector("mxGeometry"), num = (e, k) => e && e.getAttribute(k) != null ? parseFloat(e.getAttribute(k)) : null;
    cells.set(el.getAttribute("id"), {id:el.getAttribute("id"), value:tag === "mxCell" ? c.getAttribute("value") : (el.getAttribute("label") || c.getAttribute("value")), style:c.getAttribute("style") || "", vertex:c.getAttribute("vertex") === "1", edge:c.getAttribute("edge") === "1", parent:c.getAttribute("parent"), source:c.getAttribute("source"), target:c.getAttribute("target"), geo:g ? {x:num(g, "x") || 0, y:num(g, "y") || 0, w:num(g, "width"), h:num(g, "height"), pts:[...g.querySelectorAll("Array[as=points] > mxPoint")].map(p => [parseFloat(p.getAttribute("x")) || 0, parseFloat(p.getAttribute("y")) || 0])} : null});
  }
  const abs = (c, d = 0) => { const p = c.parent && cells.get(c.parent); const o = p && p.vertex && d < 8 ? abs(p, d + 1) : [0, 0]; return [(c.geo ? c.geo.x : 0) + o[0], (c.geo ? c.geo.y : 0) + o[1]]; };
  const styleOf = s => { const m = {}, parts = s.split(";").filter(Boolean); parts.forEach((p, i) => { const k = p.indexOf("="); if(k < 0){ if(i === 0) m.$shape = p; } else m[p.slice(0, k)] = p.slice(k + 1); }); return m; };
  const nodes = [], edges = [], ids = new Set();
  for(const c of cells.values()){
    if(!c.vertex || !c.geo || !c.geo.w || !c.geo.h) continue;
    const st = styleOf(c.style), sh = st.shape || st.$shape || ""; let type = "process";
    if(/rhombus|decision/i.test(sh)) type = "decision";
    else if(/^ellipse$|terminator|startstate|endstate/i.test(sh) || (st.rounded === "1" && +st.arcSize >= 40)) type = "terminal";
    else if(/parallelogram|document|data$/i.test(sh)) type = "io";
    else if(/cylinder|datastore|database/i.test(sh)) type = "system";
    else if(/^note$/i.test(sh)) type = "note";
    else if(sh === "text" || (st.strokeColor === "none" && st.fillColor === "none")) type = "text";
    else if(/swimlane|pool|lane/i.test(sh) || st.container === "1" || st.swimlane === "1") type = "zone";
    const [x, y] = abs(c), n = {key:c.id, type, text:htmlToText(c.value), x, y, w:c.geo.w, h:c.geo.h};
    const col = nearestColor(st.fillColor); if(col) n.color = col;
    nodes.push(n); ids.add(c.id);
  }
  for(const c of cells.values()){
    if(!c.edge || !ids.has(c.source) || !ids.has(c.target)) continue;
    const st = styleOf(c.style), e = {from:c.source, to:c.target, label:htmlToText(c.value)};
    e.route = /orthogonal|elbow/i.test(st.edgeStyle || "") ? "elbow" : st.curved === "1" ? "curve" : "straight";
    e.style = st.dashed === "1" ? (/^1 ?\d$/.test(st.dashPattern || "") ? "dotted" : "dashed") : "solid";
    e.arrow = st.endArrow === "none" ? (st.startArrow && st.startArrow !== "none" ? "both" : "none") : (st.startArrow && st.startArrow !== "none" ? "both" : "end");
    if(c.geo && c.geo.pts.length) e.wp = c.geo.pts.map(p => [Math.round(p[0]), Math.round(p[1])]);
    // exitX/exitY, entryX/entryY → сторона блока і точка на ній
    const side = (x, y) => { x = parseFloat(x); y = parseFloat(y); if(!isFinite(x) || !isFinite(y)) return null; const d = [[x, "left", y], [1 - x, "right", y], [y, "top", x], [1 - y, "bottom", x]].sort((a, b) => a[0] - b[0])[0]; return d[0] > .05 ? null : {side:d[1], f:Math.round(Math.min(1, Math.max(0, d[2])) * 100) / 100}; };
    const s1 = side(st.exitX, st.exitY), s2 = side(st.entryX, st.entryY);
    if(s1){ e.fromSide = s1.side; if(s1.f !== .5) e.fp = s1.f; } if(s2){ e.toSide = s2.side; if(s2.f !== .5) e.tp = s2.f; }
    edges.push(e);
  }
  if(!nodes.length) throw new Error("У діаграмі немає фігур");
  return {nodes, edges, name:"draw.io"};
}
/* --- Miro (JSON REST API v1/v2) --- */
function parseMiro(j){
  const arr = x => Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : [];
  const items = arr(Array.isArray(j) ? j : j.data || j.items || j.widgets).filter(i => i && typeof i === "object");
  const conns = arr(j.connectors).concat(items.filter(i => /connector|line/i.test(i.type)));
  const nodes = [], edges = [], ids = new Set();
  for(const it of items){
    if(/connector|line/i.test(it.type)) continue;
    const d = it.data || {}, pos = it.position || {x:it.x, y:it.y}, geo = it.geometry || {width:it.width, height:it.height};
    if(!isFinite(pos.x) || !isFinite(pos.y) || !isFinite(geo.width) || !geo.width) continue;
    const shape = String(d.shape || it.shape || it.type || ""); let type = "process";
    if(/rhomb|decision/i.test(shape)) type = "decision"; else if(/terminator|circle|oval/i.test(shape)) type = "terminal"; else if(/parallelogram|flow_chart_data|document/i.test(shape)) type = "io";
    else if(/can|cylinder|database/i.test(shape)) type = "system"; else if(/sticky|note|card/i.test(it.type)) type = "note"; else if(/^text$/i.test(it.type)) type = "text"; else if(/frame/i.test(it.type)) type = "zone";
    nodes.push({key:String(it.id), type, text:htmlToText(d.content || d.title || it.text || ""), x:pos.x - geo.width / 2, y:pos.y - geo.height / 2, w:geo.width, h:geo.height}); ids.add(String(it.id));
  }
  for(const c of conns){
    const a = String((c.startItem || c.startWidget || {}).id || ""), b = String((c.endItem || c.endWidget || {}).id || "");
    if(ids.has(a) && ids.has(b)) edges.push(makeEdge(a, b, {label:htmlToText(((c.captions || [])[0] || {}).content || c.text || "")}));
  }
  if(!nodes.length) throw new Error("У файлі Miro не знайдено фігур");
  return {nodes, edges, name:"Miro"};
}
/* --- Visio (.vsdx) --- */
async function parseVisio(ab){
  const files = await unzip(ab), dec = new TextDecoder();
  const names = [...files.keys()].filter(n => /^visio\/pages\/page\d+\.xml$/.test(n)).sort(); if(!names.length) throw new Error("У файлі Visio немає сторінок");
  const masters = new Map();
  if(files.has("visio/masters/masters.xml")){ for(const m of xmlDoc(dec.decode(await files.get("visio/masters/masters.xml")())).querySelectorAll("Master")) masters.set(m.getAttribute("ID"), (m.getAttribute("NameU") || m.getAttribute("Name") || "")); }
  const doc = xmlDoc(dec.decode(await files.get(names[0])())), shapes = [...doc.documentElement.children].filter(e => e.tagName === "Shapes").flatMap(e => [...e.children].filter(c => c.tagName === "Shape"));
  const cell = (s, n) => { const c = [...s.children].find(x => x.tagName === "Cell" && x.getAttribute("N") === n); return c ? parseFloat(c.getAttribute("V")) : null; };
  const conns = [...doc.querySelectorAll("Connects > Connect")].map(c => ({from:c.getAttribute("FromSheet"), to:c.getAttribute("ToSheet"), cell:c.getAttribute("FromCell")}));
  const lines = new Set(conns.map(c => c.from)), raw = [];
  for(const s of shapes){
    const id = s.getAttribute("ID"); if(lines.has(id)) continue;
    const w = cell(s, "Width"), h = cell(s, "Height"), px = cell(s, "PinX"), py = cell(s, "PinY"); if(!w || !h || px == null) continue;
    const master = masters.get(s.getAttribute("Master")) || s.getAttribute("NameU") || "", txt = s.querySelector(":scope > Text");
    let type = "process"; if(/decision/i.test(master)) type = "decision"; else if(/terminator|start|end/i.test(master)) type = "terminal"; else if(/data|document/i.test(master) && !/database|store/i.test(master)) type = "io"; else if(/database|store/i.test(master)) type = "system";
    raw.push({key:id, type, text:txt ? txt.textContent.replace(/\s+/g, " ").trim() : "", x:(px - (cell(s, "LocPinX") ?? w / 2)) * 96, py:(py + (h - (cell(s, "LocPinY") ?? h / 2))) * 96, w:w * 96, h:h * 96});
  }
  if(!raw.length) throw new Error("У файлі Visio не знайдено фігур");
  const top = Math.max(...raw.map(r => r.py)); const nodes = raw.map(r => ({key:r.key, type:r.type, text:r.text, x:r.x, y:top - r.py, w:r.w, h:r.h}));
  const by = new Map(); for(const c of conns){ if(!by.has(c.from)) by.set(c.from, {}); by.get(c.from)[/Begin/i.test(c.cell) ? "a" : "b"] = c.to; }
  const ids = new Set(nodes.map(n => n.key)), edges = [];
  for(const v of by.values()) if(ids.has(v.a) && ids.has(v.b)) edges.push(makeEdge(v.a, v.b));
  return {nodes, edges, name:"Visio"};
}
/* --- Mermaid (flowchart): розбір спільний із сервером (server/lib/mermaid-core.js, вбудовується під час збірки) --- */
function parseMermaid(text){
  const r = parseMermaidCore(text);
  if(!r) throw new Error("Це не схоже на Mermaid-схему (очікується «graph TD» або «flowchart LR»)");
  const zids = new Set(r.zones.map(z => z.id));
  const nodes = r.nodes.map(n => ({key:n.id, type:n.type || "process", text:n.text != null ? n.text : n.id, ...(n.zone ? {zone:n.zone} : {})}));
  const full = new Set([...r.nodes.map(n => n.zone), ...r.zones.map(z => z.parent)]);
  for(const z of r.zones) nodes.push({key:z.id, type:"zone", text:z.title, ...(z.parent ? {zone:z.parent} : {}), ...(full.has(z.id) ? {} : {w:280, h:140})});
  if(!nodes.length) throw new Error("У схемі Mermaid немає вузлів");
  // стрілка до підграфа як цілого лишається стрілкою до зони
  const edges = r.edges.map(e => makeEdge(e.from, e.to, {label:e.label, style:e.style, arrow:e.arrow}));
  return {nodes, edges, name:"Mermaid", dir:r.dir, layout:true, skipped:r.skipped, zones:zids.size};
}
/* --- вставка результату --- */
const SIDES4 = ["top", "right", "bottom", "left"];
function layoutImported(res){
  const sizeOf = n => { const s = SHAPES[n.type]; return {w:n.w || s.w, h:n.h || s.h}; };
  for(const n of res.nodes){ const z = sizeOf(n); n.w = Math.round(z.w); n.h = Math.round(z.h); }
  const byKey = new Map(res.nodes.map(n => [n.key, n])), isZone = k => byKey.has(k) && byKey.get(k).type === "zone";
  const kids = new Map(); for(const n of res.nodes) if(n.zone && isZone(n.zone) && n.zone !== n.key){ if(!kids.has(n.zone)) kids.set(n.zone, []); kids.get(n.zone).push(n); }
  const cluster = k => isZone(k) && kids.has(k);
  if(window.dagre){
    // зони з учасниками — складені вузли dagre (учасники розкладаються всередині); стрілки до зони як цілого розкладці не передаються
    const g = new dagre.graphlib.Graph({compound:true}); g.setGraph({rankdir:res.dir || "TB", nodesep:56, ranksep:72}); g.setDefaultEdgeLabel(() => ({}));
    for(const n of res.nodes){ if(cluster(n.key)){ g.setNode(n.key, {}); continue; } const d = makeNode(n.type, 0, 0, {text:n.text, w:n.w, h:n.h}); if(n.type !== "zone") n.h = Math.max(n.h, fitH(d)); g.setNode(n.key, {width:n.w, height:n.h}); }
    for(const n of res.nodes) if(n.zone && cluster(n.zone) && n.zone !== n.key) g.setParent(n.key, n.zone);
    for(const e of res.edges) if(e.from !== e.to && !cluster(e.from) && !cluster(e.to)) g.setEdge(e.from, e.to);
    dagre.layout(g); for(const n of res.nodes){ if(cluster(n.key)) continue; const q = g.node(n.key); n.x = q.x - n.w / 2; n.y = q.y - n.h / 2; }
  } else res.nodes.forEach((n, i) => { n.x = 0; n.y = i * 140; });
  // рамка зони — навколо учасників (вкладені зони — спершу внутрішні), з місцем під заголовок
  const depth = k => { let d = 0, z = byKey.get(k); while(z && z.zone && isZone(z.zone) && d < 20){ d++; z = byKey.get(z.zone); } return d; };
  for(const z of res.nodes.filter(n => cluster(n.key)).sort((a, b) => depth(b.key) - depth(a.key))){
    const m = kids.get(z.key); let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for(const n of m){ x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h); }
    z.x = x1 - 28; z.y = y1 - 52; z.w = x2 - x1 + 56; z.h = y2 - y1 + 80;
  }
}
function insertImported(res, target){
  const total = {nodes:res.nodes.length, edges:res.edges.length};
  res = {...res, nodes:res.nodes.filter(n => n && n.key != null).slice(0, 1500)};
  const keep = new Set(res.nodes.map(n => String(n.key)));
  res.edges = res.edges.filter(e => keep.has(String(e.from)) && keep.has(String(e.to))).slice(0, 4000);
  for(const n of res.nodes){ n.x = num(n.x, 0); n.y = num(n.y, 0); n.w = num(n.w, 0, 0, 20000); n.h = num(n.h, 0, 0, 20000); if(typeof n.text !== "string") n.text = n.text == null ? "" : String(n.text); if(!SHAPES[n.type]) n.type = "process"; if(!COLORS.includes(n.color)) delete n.color; }
  if(res.layout) layoutImported(res);
  const map = new Map(), ops = [];
  let sheet = S.sheet || "";
  if(target === "new"){
    sheet = "s" + Math.random().toString(36).slice(2, 7);
    saveSheets([...sheetsOf(proj()), {id:sheet, name:("Імпорт: " + (res.name || "файл")).slice(0, 40)}]);
  }
  let minX = Infinity, minY = Infinity; for(const n of res.nodes){ if(n.x < minX) minX = n.x; if(n.y < minY) minY = n.y; }
  const b = target === "here" ? bbox(S.nodes.keys()) : null, ox = b ? b.x + b.w + 120 - minX : 0, oy = b ? b.y - minY : 0;
  for(const n of res.nodes){
    const id = uid("n"); map.set(String(n.key), id);
    const w = Math.max(60, Math.round(n.w || SHAPES[n.type].w)), h = Math.max(28, Math.round(n.h || SHAPES[n.type].h));
    const d = {type:n.type, text:String(n.text || "").slice(0, 1000), who:"", x:snapV(n.x + ox), y:snapV(n.y + oy), w, h, ...(sheet ? {sheet} : {}), ...(n.color ? {color:n.color} : {})};
    if(n.type === "zone") d.z = -1;
    ops.push({k:"n", id, data:d});
  }
  for(const e of res.edges) if(map.has(String(e.from)) && map.has(String(e.to))){
    const d = {from:map.get(String(e.from)), to:map.get(String(e.to)), label:String(e.label || "").slice(0, 60), route:e.route || "elbow", style:e.style || "solid", arrow:e.arrow || "end", fromSide:SIDES4.includes(e.fromSide) ? e.fromSide : "auto", toSide:SIDES4.includes(e.toSide) ? e.toSide : "auto"};
    for(const k of ["fp", "tp"]) if(typeof e[k] === "number" && e[k] >= 0 && e[k] <= 1) d[k] = e[k];
    if(Array.isArray(e.wp) && e.wp.length) d.wp = e.wp.filter(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1])).map(p => [snapV(p[0] + ox), snapV(p[1] + oy)]);
    ops.push({k:"e", id:uid("e"), data:d});
  }
  commit(ops, false, {keepSheet:true}); // імпорт можна скасувати (Ctrl+Z), і в поточний аркуш, і в новий
  if(target === "new") switchSheet(sheet); else fit(false);
  return {nodes:res.nodes.length, edges:res.edges.length, total};
}
async function detectAndParse(buf, name){
  const u8 = new Uint8Array(buf);
  if(u8[0] === 0x50 && u8[1] === 0x4b) return parseVisio(buf);
  const text = new TextDecoder().decode(u8).replace(/^﻿/, ""), t = text.trimStart();
  if(t.startsWith("<")) return parseDrawio(text);
  if(t.startsWith("{") || t.startsWith("[")){
    let j; try{ j = JSON.parse(text); }catch(e){ throw new Error("Некоректний JSON"); }
    if(j && typeof j.nodes === "object" && !Array.isArray(j.nodes) && !j.items){
      return {nodes:Object.entries(j.nodes).map(([k, n]) => ({key:k, type:SHAPES[n.type] ? n.type : "process", text:n.text || "", x:n.x || 0, y:n.y || 0, w:n.w, h:n.h, color:n.color})), edges:Object.values(j.edges || {}).map(e => ({from:e.from, to:e.to, label:e.label, route:e.route, style:e.style, arrow:e.arrow, wp:e.wp, fromSide:e.fromSide, toSide:e.toSide, fp:e.fp, tp:e.tp})), name:"JSON"};
    }
    return parseMiro(j);
  }
  return parseMermaid(text);
}
function importFormat(u8){
  if(u8[0] === 0x50 && u8[1] === 0x4b) return "Visio";
  const t = new TextDecoder().decode(u8.subarray(0, 4096)).replace(/^\ufeff/, "").trimStart();
  if(t.startsWith("<")) return "draw.io";
  if(t.startsWith("{") || t.startsWith("[")) return /"nodes"\s*:\s*\{/.test(t) ? "JSON студії" : "Miro";
  return "Mermaid";
}
function openImport(){
  if(S.ro) return;
  const hasNodes = S.nodes.size > 0;
  openModal(`<div class="dlg" role="dialog" aria-label="Імпорт"><div class="dlg-h"><h2>Імпорт схеми</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Підтримуються: <b>draw.io</b> (.drawio, .xml, у тому числі стиснуті), <b>Visio</b> (.vsdx), <b>Miro</b> (JSON, експорт через API), <b>Mermaid</b> (текст «graph TD…») і JSON цієї студії.</p>
    <label class="drop" id="imDrop">${ic("upload")}<span id="imDropT">Перетягніть файл .drawio / .vsdx / .json сюди або <u>оберіть</u></span><input type="file" id="imFile" class="vh" accept=".drawio,.xml,.vsdx,.json,.mmd,.txt,.md"></label><textarea class="fld" id="imText" rows="6" placeholder="…або вставте текст Mermaid чи XML/JSON тут"></textarea>
    <label class="lbl" for="imTarget">Куди додати</label><select class="fld" id="imTarget"><option value="new">На новий аркуш${hasNodes ? " (рекомендовано)" : ""}</option><option value="here"${hasNodes ? "" : " selected"}>На поточний аркуш, поруч з наявним</option></select>
    <p class="hint" id="imInfo" hidden></p><div class="auth-err" id="imErr" hidden></div></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="imGo">Імпортувати</button></div></div>`, m => {
    const err = t => { const e = $("#imErr", m); e.textContent = t; e.hidden = !t; };
    // розпізнаний формат і кількість блоків — ще до «Імпортувати»; розібраний результат використовується й для імпорту
    let pre = null, seq = 0;
    const src = () => { const f = $("#imFile", m).files[0], txt = $("#imText", m).value.trim(); return {f, txt, key:f ? "f:" + f.name + ":" + f.size + ":" + f.lastModified : txt ? "t:" + txt : ""}; };
    const parse = async ({f, txt}) => { const buf = f ? await f.arrayBuffer() : new TextEncoder().encode(txt).buffer; return {res:await detectAndParse(buf, f ? f.name : ""), fmt:importFormat(new Uint8Array(buf))}; };
    const preview = async () => {
      const s = src(), my = ++seq, info = $("#imInfo", m); err("");
      if(s.f) $("#imDropT", m).textContent = s.f.name;
      if(!s.key){ pre = null; info.hidden = true; return; }
      try{ const r = await parse(s); if(my !== seq) return; pre = {key:s.key, ...r}; info.textContent = `Формат: ${r.fmt} · ${plural((r.res.nodes || []).length, "блок", "блоки", "блоків")}, ${plural((r.res.edges || []).length, "зв'язок", "зв'язки", "зв'язків")}`; info.hidden = false; }
      catch(e){ if(my !== seq) return; pre = null; info.hidden = true; err((e && e.message) || "Не вдалося прочитати файл"); }
    };
    $("#imFile", m).addEventListener("change", preview);
    $("#imText", m).addEventListener("input", () => { clearTimeout(preview.t); preview.t = setTimeout(preview, 300); });
    const drop = $("#imDrop", m);
    drop.addEventListener("dragover", ev => { ev.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", ev => { ev.preventDefault(); drop.classList.remove("over"); const fl = ev.dataTransfer && ev.dataTransfer.files; if(fl && fl.length){ try{ $("#imFile", m).files = fl; }catch(e){ /* браузер не дозволяє підставити файли */ } preview(); } });
    $("#imGo", m).addEventListener("click", async () => {
      err(""); const s0 = src(), f = s0.f;
      if(!s0.key){ err("Виберіть файл або вставте текст"); return; }
      try{
        const res = pre && pre.key === s0.key ? pre.res : (await parse(s0)).res; pre = null;
        if(f && res.name && !res.layout) res.name = f.name.replace(/\.\w+$/, "").slice(0, 24) || res.name;
        if(res.layout && !window.dagre) await needDagre(); // без модуля розкладки блоки стануть стовпчиком
        const u0 = S.undo[S.undo.length - 1], r = insertImported(res, $("#imTarget", m).value); closeModal();
        toast(`Імпортовано: ${plural(r.nodes, "блок", "блоки", "блоків")}, ${plural(r.edges, "зв'язок", "зв'язки", "зв'язків")}${r.total.nodes > r.nodes ? ` (з ${r.total.nodes}: більше 1500 блоків не імпортується)` : ""}${res.skipped ? `; не розпізнано рядків: ${res.skipped}` : ""}. Ctrl+Z — скасувати`, {action:undoAction(u0)});
      }catch(e){ err((e && e.message) || "Не вдалося прочитати файл"); }
    });
  });
}

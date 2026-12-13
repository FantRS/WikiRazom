/* ===================== auto layout ===================== */
function layoutMenu(anchor){
  const sub = S.sel.size > 1;
  showMenu(anchor, [{mh:sub ? "Упорядкувати виділене" : "Упорядкувати всю схему"}, {icon:"layout", label:"Зверху вниз", key:"Shift L", act:() => autoLayout("TB")}, {icon:"layout", label:"Зліва направо", act:() => autoLayout("LR")}]);
}
function animateTo(target, done){
  if(Object.keys(target).length > 400){ done(); return; } // велика схема: без анімації, одразу результат
  for(const id of Object.keys(target)) if(!P(id)) delete target[id]; // блок встигли видалити
  const from = {}; for(const id of Object.keys(target)){ const n = P(id); from[id] = {x:n.x, y:n.y, w:n.w, h:n.h}; }
  const reduce = REDUCED.matches, dur = reduce ? 0 : 360, t0 = performance.now();
  const step = now => {
    const t = dur ? Math.min(1, (now - t0)/dur) : 1, e = 1 - Math.pow(1 - t, 3);
    S.anim = {}; for(const id in target){ const a = from[id], b = target[id]; S.anim[id] = {x:a.x + (b.x - a.x)*e, y:a.y + (b.y - a.y)*e}; if(b.w != null) S.anim[id].w = a.w + (b.w - a.w)*e; if(b.h != null) S.anim[id].h = a.h + (b.h - a.h)*e; }
    renderNow(); if(t < 1) requestAnimationFrame(step); else { S.anim = null; done(); }
  };
  requestAnimationFrame(step);
}
/* dagre підвантажується на вимогу (і у вільну хвилину після запуску), а не блокує завантаження сторінки.
   Невдала спроба не запам'ятовується: наступний виклик пробує знову */
let dagreP = null;
const DAGRE_SRC = SELF ? ["vendor/dagre.min.js"] : ["https://cdn.jsdelivr.net/npm/dagre@0.8.5/dist/dagre.min.js", "https://cdnjs.cloudflare.com/ajax/libs/dagre/0.8.5/dagre.min.js"];
function loadDagre(){
  if(window.dagre) return Promise.resolve(window.dagre);
  if(dagreP) return dagreP;
  const one = src => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.async = true; s.onload = () => window.dagre ? res(window.dagre) : rej(new Error("dagre")); s.onerror = () => { s.remove(); rej(new Error("dagre")); }; document.head.appendChild(s); });
  return dagreP = DAGRE_SRC.reduce((p, src) => p.catch(() => one(src)), Promise.reject()).catch(e => { dagreP = null; throw e; });
}
async function needDagre(){ try{ await loadDagre(); return true; }catch(e){ toast("Не вдалося завантажити модуль розкладки"); return false; } }
/* dagre: граф-специфікація -> координати центрів. Та сама функція працює і в Web Worker (vendor/layout-worker.js) */
function runDagre(spec){
  const g = new dagre.graphlib.Graph({multigraph:true});
  g.setGraph(spec.opts); g.setDefaultEdgeLabel(() => ({}));
  for(const [id, w, h] of spec.nodes) g.setNode(id, {width:w, height:h});
  spec.edges.forEach(([a, b, lw], k) => g.setEdge(a, b, lw ? {width:lw, height:26, labelpos:"c"} : {}, "k" + k));
  dagre.layout(g);
  const out = {}; for(const [id] of spec.nodes){ const q = g.node(id); out[id] = [q.x, q.y]; } return out;
}
let LW = null, lwSeq = 0;
const lwWait = new Map(); // id -> {resolve, fallback, t}
function layoutWorker(){
  if(LW) return LW;
  LW = new Worker("vendor/layout-worker.js");
  LW.onmessage = ev => { const w = ev.data && lwWait.get(ev.data.id); if(!w) return; lwWait.delete(ev.data.id); clearTimeout(w.t); ev.data.ok ? w.resolve(ev.data.out) : w.fallback(); };
  LW.onerror = () => { const all = [...lwWait.values()]; lwWait.clear(); LW = null; all.forEach(w => { clearTimeout(w.t); w.fallback(); }); };
  return LW;
}
/* великі схеми впорядковуються у фоновому потоці, щоб інтерфейс не завмирав */
function layoutSpecs(specs){
  const size = specs.reduce((a, s) => a + s.nodes.length, 0);
  if(!SELF || size < 150 || typeof Worker === "undefined") return Promise.resolve(specs.map(runDagre));
  return new Promise(resolve => {
    const fallback = () => resolve(specs.map(runDagre));
    try{
      const w = layoutWorker(), id = ++lwSeq;
      const t = setTimeout(() => { if(lwWait.delete(id)) fallback(); }, 60000);
      lwWait.set(id, {resolve, fallback, t});
      w.postMessage({id, specs});
    }catch(e){ fallback(); }
  });
}
async function autoLayout(dir){
  if(S.ro || S.layoutBusy) return;
  if(!window.dagre){ S.layoutBusy = true; let ok; try{ ok = await needDagre(); } finally { S.layoutBusy = false; } if(!ok || S.ro) return; }
  const sub = S.sel.size > 1, pid0 = S.pid, sheet0 = S.sheet || "";
  const ids = sub ? [...S.sel].filter(id => S.nodes.get(id) && S.nodes.get(id).type !== "zone") : [...S.nodes.keys()];
  const N = new Map(ids.map(id => [id, P(id)]));
  const zones = sub ? [] : [...N].filter(([,n]) => n.type === "zone");
  const items = [...N].filter(([,n]) => n.type !== "zone");
  if(items.length < 2){ toast("Замало блоків, щоб упорядкувати"); return; }
  const center = n => [n.x + n.w/2, n.y + n.h/2];
  const groupOf = new Map();
  for(const [id, n] of items){
    const [cx, cy] = center(n); let best = null;
    for(const [zid, z] of zones) if(cx > z.x && cx < z.x + z.w && cy > z.y && cy < z.y + z.h && (!best || z.w*z.h < best[1].w*best[1].h)) best = [zid, z];
    groupOf.set(id, best ? best[0] : "_free");
  }
  const groups = new Map();
  for(const [id] of items){ const g = groupOf.get(id); if(!groups.has(g)) groups.set(g, []); groups.get(g).push(id); }
  for(const [zid] of zones) if(!groups.has(zid)) groups.set(zid, []);
  const edges = [...S.edges.values()].filter(e => N.has(e.from) && N.has(e.to) && e.from !== e.to);
  const dotted = e => e.style === "dotted";
  const dottedBy = new Map(); for(const e of edges) if(dotted(e)) for(const k of [e.from, e.to]){ if(!dottedBy.has(k)) dottedBy.set(k, []); dottedBy.get(k).push(e); }
  const laid = [];
  const pre = [];
  for(const [gid, gids] of groups){
    const set = new Set(gids), deg = new Map(gids.map(id => [id, 0]));
    for(const e of edges) if(!dotted(e) && set.has(e.from) && set.has(e.to)){ deg.set(e.from, deg.get(e.from) + 1); deg.set(e.to, deg.get(e.to) + 1); }
    const sat = new Map();
    for(const id of gids){ if(deg.get(id) > 0) continue; const e = (dottedBy.get(id) || [])[0]; if(!e) continue; const o = e.from === id ? e.to : e.from; if(set.has(o) && deg.get(o) > 0) sat.set(id, o); }
    const main = gids.filter(id => !sat.has(id));
    const spec = main.length ? {opts:{rankdir:dir, nodesep:dir === "TB" ? 56 : 44, ranksep:dir === "TB" ? 64 : 96, edgesep:24, marginx:0, marginy:0},
      nodes:main.map(id => { const n = N.get(id); return [id, n.w, n.h]; }),
      edges:edges.filter(e => !dotted(e) && set.has(e.from) && set.has(e.to) && !sat.has(e.from) && !sat.has(e.to)).map(e => [e.from, e.to, e.label ? Math.min(210, mw(e.label, `500 12.5px ${FONT}`) + 20) : 0])} : null;
    pre.push({gid, gids, sat, main, spec});
  }
  const big = N.size >= 150; S.layoutBusy = true;
  const busyT = big ? setTimeout(() => toast("Упорядковую схему…"), 250) : 0;
  const guardT = setTimeout(() => { S.layoutBusy = false; }, 90000); // за будь-якої помилки впорядкування не «заклинить»
  let res;
  try{ res = await layoutSpecs(pre.filter(g => g.spec).map(g => g.spec)); }
  catch(e){ console.error(e); S.layoutBusy = false; clearTimeout(guardT); toast("Не вдалося впорядкувати схему"); return; }
  finally{ clearTimeout(busyT); }
  // поки рахувалося: інший проєкт, аркуш або перегляд пропозиції — результат уже недоречний
  if(S.pid !== pid0 || (S.sheet || "") !== sheet0 || S.preview){ S.layoutBusy = false; return; }
  let ri = 0;
  for(const {gid, gids, sat, main, spec} of pre){
    const pos = {};
    if(spec){ const r = res[ri++]; for(const id of main){ const n = N.get(id), q = r[id]; pos[id] = {x:q[0] - n.w/2, y:q[1] - n.h/2}; } }
    const overlaps = (x, y, n, skip) => Object.entries(pos).find(([oid, q]) => { if(oid === skip) return false; const o = N.get(oid); return !(x + n.w + 16 <= q.x || x >= q.x + o.w + 16 || y + n.h + 12 <= q.y || y >= q.y + o.h + 12); });
    const offs = new Map();
    for(const [id, anc] of sat){
      const a = pos[anc], an = N.get(anc), n = N.get(id), o = offs.get(anc) || 0;
      let x = dir === "TB" ? a.x + an.w + 48 : a.x + o, y = dir === "TB" ? a.y + o : a.y + an.h + 40;
      for(let i = 0; i < 40; i++){ const hit = overlaps(x, y, n, id); if(!hit) break; const q = hit[1], on = N.get(hit[0]); if(dir === "TB") x = q.x + on.w + 24; else y = q.y + on.h + 20; }
      pos[id] = {x, y}; offs.set(anc, o + (dir === "TB" ? n.h + 16 : n.w + 16));
    }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for(const [id, q] of Object.entries(pos)){ const n = N.get(id); x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + n.w); y2 = Math.max(y2, q.y + n.h); }
    if(x1 === Infinity){ x1 = y1 = 0; x2 = 320; y2 = 120; }
    const orig = gid === "_free" ? bbox(gids) : N.get(gid);
    laid.push({gid, pos, x1, y1, bw:x2 - x1, bh:y2 - y1, ox:orig ? orig.x : 0, oy:orig ? orig.y : 0});
  }
  const all = bbox(ids) || {x:0, y:0};
  let vertical = true;
  if(zones.length > 1){ const xs = zones.map(([,z]) => z.x + z.w/2), ys = zones.map(([,z]) => z.y + z.h/2); vertical = (Math.max(...ys) - Math.min(...ys)) >= (Math.max(...xs) - Math.min(...xs)); }
  laid.sort((a,b) => vertical ? a.oy - b.oy : a.ox - b.ox);
  const PAD = 36, HEAD = 56, GAP = 48;
  const zl = laid.filter(l => l.gid !== "_free");
  const zoneW = Math.max(0, ...zl.map(l => l.bw + PAD*2)), zoneH = Math.max(0, ...zl.map(l => l.bh + PAD + HEAD));
  const out = {}; let cx = snapV(all.x), cy = snapV(all.y);
  for(const l of laid){
    let ox, oy, w, h;
    if(l.gid === "_free"){ w = l.bw; h = l.bh; ox = cx; oy = cy; }
    else {
      w = vertical ? zoneW : l.bw + PAD*2; h = vertical ? l.bh + PAD + HEAD : zoneH;
      out[l.gid] = {x:cx, y:cy, w:Math.max(w, 320), h:Math.max(h, 160)};
      ox = cx + (Math.max(w, 320) - l.bw)/2; oy = cy + HEAD;
      w = Math.max(w, 320); h = Math.max(h, 160);
    }
    for(const [id, q] of Object.entries(l.pos)) out[id] = {x:snapV(ox + q.x - l.x1), y:snapV(oy + q.y - l.y1)};
    if(vertical) cy += h + GAP; else cx += w + GAP;
  }
  const edgeOps = [...S.edges].filter(([,e]) => N.has(e.from) && N.has(e.to) && ((e.fromSide && e.fromSide !== "auto") || (e.toSide && e.toSide !== "auto") || e.mx != null || e.my != null || e.wp || e.fp != null || e.tp != null)).map(([eid, e]) => ({k:"e", id:eid, data:(() => { const x = {...e, fromSide:"auto", toSide:"auto"}; delete x.wp; delete x.fp; delete x.tp; delete x.mx; delete x.my; return x; })()}));
  S.sel.size <= 1 && selectOnly([]);
  for(const id of Object.keys(out)) if(!S.nodes.has(id)) delete out[id];
  animateTo(out, () => {
    S.layoutBusy = false;
    if(S.pid !== pid0 || S.preview) return;
    commit(Object.entries(out).filter(([id]) => S.nodes.has(id)).map(([id, v]) => ({k:"n", id, data:{...S.nodes.get(id), ...v}})).concat(edgeOps.filter(o => S.edges.has(o.id))));
    if(!sub) fit(true);
    toast("Схему впорядковано. Ctrl+Z — повернути як було");
  });
}

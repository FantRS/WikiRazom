/* ===================== selection ops ===================== */
function deleteSel(){
  if(S.ro) return;
  if(S.selEdge){ commit([{k:"e", id:S.selEdge, data:null}]); S.selEdge = null; renderInspector(true); return; }
  if(!S.sel.size) return;
  const ids = [...S.sel].filter(id => !isLocked(id));
  if(!ids.length){ toast("Блоки заблоковано: розблокуйте їх, щоб видалити"); return; }
  const gone = new Set(ids), ops = ids.map(id => ({k:"n", id, data:null}));
  for(const [eid, e] of S.edges) if(gone.has(e.from) || gone.has(e.to)) ops.push({k:"e", id:eid, data:null});
  const n = ids.length, u0 = S.undo[S.undo.length - 1]; S.sel = new Set([...S.sel].filter(id => !gone.has(id))); commit(ops); renderInspector(true);
  toast(plural(n, "блок видалено", "блоки видалено", "блоків видалено") + ". Ctrl+Z — повернути", {action:undoAction(u0)});
}
function copySel(){
  if(!S.sel.size) return false;
  const nodes = {}; for(const id of S.sel) nodes[id] = clone(S.nodes.get(id));
  const edges = {}; for(const [eid,e] of S.edges) if(S.sel.has(e.from) && S.sel.has(e.to)) edges[eid] = clone(e);
  S.clip = {nodes, edges}; S.pasteN = 0; S.clipMark = "studio-blocks:" + uid("c"); return true;
}
function paste(at){
  if(S.ro || !S.clip) return;
  S.pasteN++;
  const map = {}; const ops = []; const b = (() => { let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity; for(const n of Object.values(S.clip.nodes)){ x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h); } return {x:x1, y:y1, w:x2 - x1, h:y2 - y1}; })();
  let off = at ? [snapV(at[0]) - b.x, snapV(at[1]) - b.y] : [32*S.pasteN, 32*S.pasteN];
  if(!at){ // скопійоване поза екраном (інший аркуш, далеке місце): вставляємо під курсор або в центр видимої частини
    const r = svg.getBoundingClientRect(), [vx1, vy1] = toWorld(r.left, r.top), [vx2, vy2] = toWorld(r.right, r.bottom), x = b.x + off[0], y = b.y + off[1];
    if(x > vx2 || x + b.w < vx1 || y > vy2 || y + b.h < vy1){
      const lp = S.lastPtr && S.lastPtr[0] >= r.left && S.lastPtr[0] <= r.right && S.lastPtr[1] >= r.top && S.lastPtr[1] <= r.bottom ? S.lastPtr : [r.left + r.width/2, r.top + r.height/2], [cx, cy] = toWorld(lp[0], lp[1]);
      off = [snapV(cx - b.w/2) - b.x, snapV(cy - b.h/2) - b.y];
    }
  }
  const gmap = {};
  for(const [id, n] of Object.entries(S.clip.nodes)){ const nid = uid("n"); map[id] = nid; const d = {...clone(n), x:n.x + off[0], y:n.y + off[1]}; if(d.group) d.group = gmap[d.group] || (gmap[d.group] = uid("g")); ops.push({k:"n", id:nid, data:d}); }
  for(const e of Object.values(S.clip.edges)) ops.push({k:"e", id:uid("e"), data:shiftEdge({...clone(e), from:map[e.from], to:map[e.to]}, off[0], off[1])});
  commit(ops); selectOnly(Object.values(map));
  if(!at){ const ids = Object.values(map), r = svg.getBoundingClientRect(), bb = bbox(ids); if(bb){ const [x1, y1] = toScreen(bb.x, bb.y), [x2, y2] = toScreen(bb.x + bb.w, bb.y + bb.h); if(x2 < 0 || y2 < 0 || x1 > r.width || y1 > r.height) fit(false, ids); } }
}
svg.addEventListener("pointermove", ev => { S.lastPtr = [ev.clientX, ev.clientY]; }, {passive:true});
svg.addEventListener("pointerleave", () => { S.lastPtr = null; });
function duplicateSel(){ const prev = S.clip, pm = S.clipMark, pn = S.pasteN; if(copySel()) paste(); S.clip = prev; S.clipMark = pm; S.pasteN = pn; }
function zorder(dir){
  if(!S.sel.size) return;
  const zs = [...S.nodes.values()].map(n => n.z || 0); const v = dir > 0 ? Math.max(0, ...zs) + 1 : Math.min(0, ...zs) - 1;
  commit([...S.sel].map(id => ({k:"n", id, data:{...S.nodes.get(id), z:v}})));
}
function nudge(dx, dy){ if(!S.sel.size || S.ro) return; commit([...[...S.sel].map(id => { const n = S.nodes.get(id); return {k:"n", id, data:{...n, x:n.x + dx, y:n.y + dy}}; }), ...rigidEdgeOps(new Map([...S.sel].filter(id => !isLocked(id)).map(id => [id, [dx, dy]])))]); }
function align(mode){
  const ids = [...S.sel]; if(ids.length < 2) return; const b = bbox(ids); const ops = [];
  if(mode === "dh" || mode === "dv"){
    const arr = ids.map(id => [id, S.nodes.get(id)]).sort((a,c) => mode === "dh" ? a[1].x - c[1].x : a[1].y - c[1].y);
    const total = arr.reduce((s,[,n]) => s + (mode === "dh" ? n.w : n.h), 0); const gap = ((mode === "dh" ? b.w : b.h) - total) / (arr.length - 1);
    let cur = mode === "dh" ? b.x : b.y;
    for(const [id, n] of arr){ ops.push({k:"n", id, data:{...n, [mode === "dh" ? "x" : "y"]:Math.round(cur)}}); cur += (mode === "dh" ? n.w : n.h) + gap; }
  } else for(const id of ids){
    const n = S.nodes.get(id); const d = {...n};
    if(mode === "l") d.x = b.x; if(mode === "c") d.x = Math.round(b.x + b.w/2 - n.w/2); if(mode === "r") d.x = b.x + b.w - n.w;
    if(mode === "t") d.y = b.y; if(mode === "m") d.y = Math.round(b.y + b.h/2 - n.h/2); if(mode === "b") d.y = b.y + b.h - n.h;
    ops.push({k:"n", id, data:d});
  }
  commit(ops);
}
function typeData(c, t){
  const d = {...c, type:t};
  if(t === "zone" || c.type === "zone" || t === "text" || c.type === "text"){ d.w = SHAPES[t].w; d.h = SHAPES[t].h; if(t === "zone") d.z = Math.min(-1, c.z || 0); }
  if(!c.color || c.color === SHAPES[c.type]?.color) delete d.color;
  return d;
}
function changeType(id, t){ const c = S.nodes.get(id); if(!c || S.ro) return; commit([{k:"n", id, data:typeData(c, t)}]); renderInspector(true); }
function changeTypeSel(t, ids){ if(S.ro) return; const ops = ids.filter(id => S.nodes.has(id) && S.nodes.get(id).type !== t).map(id => ({k:"n", id, data:typeData(S.nodes.get(id), t)})); if(ops.length) commit(ops); renderInspector(true); }
function patchEdge(patch){ if(!S.selEdge || S.ro) return; commit([{k:"e", id:S.selEdge, data:{...S.edges.get(S.selEdge), ...patch}}]); renderInspector(true); }
// ids — блоки, для яких зміну почали (відкладений запис зі списку панелі: виділення могло вже змінитися)
// поля даних (fields) зливаються з наявними: змінюються лише передані ключі ("" чи null — прибрати ключ); undefined прибирає поле блока
function patchSel(patch, ids){
  if(S.ro) return;
  commit((ids ? ids.filter(id => S.nodes.has(id)) : [...S.sel].filter(id => S.nodes.has(id))).map(id => {
    const n = S.nodes.get(id), d = {...n, ...patch};
    if(patch.fields){ const f = {...(n.fields || {})}; for(const [k, v] of Object.entries(patch.fields)){ if(v === "" || v == null) delete f[k]; else f[k] = v; } if(Object.keys(f).length) d.fields = f; else delete d.fields; }
    for(const k of Object.keys(patch)) if(patch[k] === undefined) delete d[k];
    return {k:"n", id, data:d};
  }));
  renderInspector(true);
}

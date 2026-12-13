/* ===================== pointer interaction ===================== */
const pts = new Map(); let pinch = null, lastDown = {key:null, t:0};
const HOVER_NONE = matchMedia("(hover: none)").matches;
function hoverAt(wx, wy){
  const pad = 40 / S.view.k;
  const near = id => { const n = P(id); return n && n.type !== "zone" && wx > n.x - pad && wx < n.x + n.w + pad && wy > n.y - pad && wy < n.y + n.h + pad; };
  if(S.hover && near(S.hover)){ const inner = nodeAt(wx, wy); if(!inner || inner === S.hover) return S.hover; return inner; }
  for(const id of S.sel) if(near(id)) return id;
  return nodeAt(wx, wy);
}
svg.addEventListener("pointerleave", () => { if(S.hover){ S.hover = null; S.hoverQa = null; renderOverlay(); } });
/* вставка в потік: блок без стрілок (перетягнутий або новий з панелі), відпущений на стрілку A → B, стає між ними: A → N → B одним записом.
   Геометрія стрілок рахується раз на початку перетягування (D.eg); [Alt] — не вставляти; пунктирні примітки (dotted) — не потік, у них не вставляємо */
const DROP_TYPES = new Set(["process", "decision", "io", "system", "question"]);
function dropEdgeAt(n, skipId, D){
  if(!D.eg) D.eg = S.edges.size > 3000 ? [] : [...S.edges].filter(([, e]) => e.from !== skipId && e.to !== skipId && e.style !== "dotted").map(([eid, e]) => { const g = edgeGeom(e); return [eid, g ? g.pts || [g.s, g.t] : []]; });
  const r = {x:n.x + n.w*.2, y:n.y + n.h*.2, w:n.w*.6, h:n.h*.6};
  for(const [eid, pts] of D.eg) for(let i = 1; i < pts.length; i++) if(segHit(pts[i-1], pts[i], r)) return {eid, seg:[pts[i-1], pts[i]]};
  return null;
}
const hasEdges = id => { for(const e of S.allEdges.values()) if(e.from === id || e.to === id) return true; return false; };
function insertOnEdgeOps(drop, id, n){
  const e = S.edges.get(drop.eid); if(!e) return null;
  const d = {...n}, [p, q] = drop.seg;
  if(Math.abs(p[1] - q[1]) < 1) d.y = Math.round(p[1] - d.h/2); else if(Math.abs(p[0] - q[0]) < 1) d.x = Math.round(p[0] - d.w/2); // центр блока — на осі стрілки
  const base = {route:e.route || "elbow", style:e.style || "solid", arrow:e.arrow || "end", ...(e.color ? {color:e.color} : {})};
  return [{k:"n", id, data:d}, {k:"e", id:drop.eid, data:null},
    {k:"e", id:uid("e"), data:{...base, from:e.from, to:id, label:e.label || "", fromSide:e.fromSide || "auto", toSide:"auto", ...(e.fp != null ? {fp:e.fp} : {})}},
    {k:"e", id:uid("e"), data:{...base, from:id, to:e.to, label:"", fromSide:"auto", toSide:e.toSide || "auto", ...(e.tp != null ? {tp:e.tp} : {})}}];
}
function dropOverlay(u){
  const e = S.dropHL && S.edges.get(S.dropHL); if(!e) return ""; const g = edgeGeom(e); if(!g) return "";
  return `<path d="${g.d}" fill="none" stroke="var(--accent)" stroke-width="${7*u}" stroke-opacity=".35" stroke-linecap="round" pointer-events="none"/><path d="${g.d}" fill="none" stroke="var(--accent)" stroke-width="${2.5*u}" pointer-events="none"/>`;
}
function partOf(t){ const el = t.closest && t.closest("[data-part]"); return el ? {part:el.dataset.part, id:el.dataset.id, dir:el.dataset.dir, end:el.dataset.end, i:el.dataset.i} : {part:"bg"}; }
svg.addEventListener("pointerdown", ev => {
  // права кнопка — лише контекстне меню: без захоплення вказівника, інакше меню отримує полотно замість блока
  if(ev.button === 2){ if(S.editing) finishEdit(); return; }
  if(S.editing) finishEdit();
  closeMenu();
  pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
  if(pts.size === 2){ stopViewAnim(); const [a,b] = [...pts.values()]; pinch = {d:Math.hypot(a[0]-b[0], a[1]-b[1]), k:S.view.k, mx:(a[0]+b[0])/2, my:(a[1]+b[1])/2}; S.drag = null; return; }
  const [wx, wy] = toWorld(ev.clientX, ev.clientY);
  const hit = partOf(ev.target);
  try{ svg.setPointerCapture(ev.pointerId); }catch(e){ /* вказівник уже відпущено */ }
  const base = {sx:ev.clientX, sy:ev.clientY, wx, wy, moved:false, shift:ev.shiftKey || ev.metaKey || ev.ctrlKey};
  const now = Date.now(), key = hit.part + ":" + (hit.id || ""), dbl = key === lastDown.key && now - lastDown.t < 380 && Math.hypot(ev.clientX - (lastDown.x||0), ev.clientY - (lastDown.y||0)) < 8;
  lastDown = {key, t:now, x:ev.clientX, y:ev.clientY};
  const panMode = ev.button === 1 || S.space || S.tool === "hand" || (ev.pointerType === "touch" && (hit.part === "bg" || hit.part === "zbody") && !(dbl && !S.ro));
  if(panMode){ stopViewAnim(); S.drag = {kind:"pan", vx:S.view.x, vy:S.view.y, ...base}; svg.classList.add("panning"); return; }
  if(dbl && !S.ro){
    // редактор відкриваємо після поточної події: інакше наступний mousedown забирає фокус і одразу закриває його
    if(hit.part === "node" || hit.part === "zhead"){ ev.preventDefault(); selectOnly([hit.id]); setTimeout(() => startEdit(hit.id), 0); return; }
    if(hit.part === "edge"){ ev.preventDefault(); selectOnly([], hit.id); setTimeout(() => startEdit(hit.id, "label"), 0); return; }
    if(hit.part === "bg" || hit.part === "zbody"){ addNodeAt("process", wx, wy, true); return; }
  }
  switch(hit.part){
    case "link": S.drag = {kind:"linkclick", id:hit.id, ...base}; return;
    case "fbadge": openFiles(hit.id); S.drag = {kind:"none", ...base}; return;
    case "cbadge": selectOnly([hit.id]); openComments(); S.drag = {kind:"none", ...base}; return;
    case "qa": S.drag = {kind:"qa", id:hit.id, dir:hit.dir, ...base}; return;
    case "rs": { const n = P(hit.id); if(!n) return; S.drag = {kind:"resize", id:hit.id, dir:hit.dir, ow:n.w, oh:n.h, ...base}; return; }
    case "eend": S.drag = {kind:"reconnect", id:hit.id, end:hit.end, ...base}; render(); return;
    case "bend": if(dbl){ const e0 = {...S.edges.get(hit.id)}; delete e0.mx; delete e0.my; commit([{k:"e", id:hit.id, data:e0}]); toast("Згин скинуто: лінія знову прокладається автоматично"); return; } S.drag = {kind:"bend", id:hit.id, axis:hit.dir, e:S.edges.get(hit.id), val:null, ...base}; return;
    case "wp": {
      const e0 = S.edges.get(hit.id); if(!e0 || S.ro) return;
      if(dbl){ const arr = (e0.wp || []).filter((_, j) => j !== +hit.i); commit([{k:"e", id:hit.id, data:withPatch(e0, {wp:arr.length ? arr : undefined})}]); return; }
      S.drag = {kind:"wpmove", id:hit.id, i:+hit.i, e:e0, arr:clone(e0.wp), ...base}; return;
    }
    case "wpadd": {
      const e0 = S.edges.get(hit.id); if(!e0 || S.ro) return;
      const arr = clone(e0.wp || []); arr.splice(+hit.i, 0, [snapV(wx), snapV(wy)]);
      S.drag = {kind:"wpmove", id:hit.id, i:+hit.i, e:e0, arr, created:true, ...base}; render(); return;
    }
    case "react": selectOnly([hit.id]); reactMenu({clientX:ev.clientX, clientY:ev.clientY}, hit.id); S.drag = {kind:"none", ...base}; return;
    case "edge": selectOnly([], hit.id); S.drag = {kind:"none", ...base}; return;
    case "node": case "zhead": {
      if(base.shift){ const s = new Set(S.sel); s.has(hit.id) ? s.delete(hit.id) : s.add(hit.id); selectOnly([...s]); S.drag = {kind:"none", ...base}; return; }
      const fresh = !S.sel.has(hit.id); if(fresh) selectOnly(ev.altKey ? [hit.id] : expandGroup([hit.id]));
      if(S.ro){ S.drag = {kind:"none", ...base}; return; }
      const group = new Set(S.sel);
      for(const id of S.sel){ const n = S.nodes.get(id); if(n && n.type === "zone") for(const [oid,o] of S.nodes) if(o.x >= n.x && o.y >= n.y && o.x + o.w <= n.x + n.w && o.y + o.h <= n.y + n.h) group.add(oid); }
      const orig = {}; for(const g of group){ const n = S.nodes.get(g); if(n && !n.locked) orig[g] = {x:n.x, y:n.y}; }
      if(!orig[hit.id]){ if(Object.keys(orig).length === 0 && group.size) toast("Блок заблоковано: розблокуйте його в панелі властивостей або через правий клік"); S.drag = {kind:"none", ...base}; return; }
      S.drag = {kind:"move", id:hit.id, group:[...group].filter(g => orig[g]), orig, pos:{}, fresh, alt:ev.altKey, ...base};
      return;
    }
    default: {
      if(!base.shift && (S.sel.size || S.selEdge)) selectOnly([]);
      S.drag = {kind:"marquee", cx:wx, cy:wy, base:base.shift ? new Set(S.sel) : new Set(), ...base};
    }
  }
});
svg.addEventListener("pointermove", ev => {
  const [wx, wy] = toWorld(ev.clientX, ev.clientY);
  if(S.nroom && !(S.drag && S.drag.kind === "pan")){ try{ S.nroom.presence({x:Math.round(wx), y:Math.round(wy), sh:S.sheet || ""}); }catch(e){ /* кімнату вже закрито — присутність не критична */ } }
  if(!S.drag && !HOVER_NONE){
    const h = hoverAt(wx, wy); const qe = ev.target.closest && ev.target.closest("[data-part=qa]"); const hq = qe ? qe.dataset.id + ":" + qe.dataset.dir : null;
    if(h !== S.hover || hq !== S.hoverQa){ S.hover = h; S.hoverQa = hq; renderOverlay(); }
  }
  if(!pts.has(ev.pointerId)) return;
  pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
  if(pinch && pts.size === 2){ const [a,b] = [...pts.values()]; const d = Math.hypot(a[0]-b[0], a[1]-b[1]); const mx = (a[0]+b[0])/2, my = (a[1]+b[1])/2; S.view.x += mx - pinch.mx; S.view.y += my - pinch.my; pinch.mx = mx; pinch.my = my; zoomTo(pinch.k * d / pinch.d, mx, my, true); return; }
  const D = S.drag; if(!D) return;
  const dxs = ev.clientX - D.sx, dys = ev.clientY - D.sy;
  if(!D.moved && Math.hypot(dxs, dys) < 4) return;
  D.moved = true;
  if(D.kind === "pan"){ S.view.x = D.vx + dxs; S.view.y = D.vy + dys; viewChanged(); return; }
  if(D.kind === "move"){
    let dx = wx - D.wx, dy = wy - D.wy; S.guides = [];
    const lead = S.nodes.get(D.id), lo = D.orig[D.id];
    if(lead && !ev.altKey){
      // напрямні: краї й центри нерухомих блоків — відсортовані один раз на початку перетягування, далі двійковий пошук
      if(!D.gx){ const gx = [], gy = []; for(const [id, n] of S.nodes) if(!D.orig[id] && n.type !== "zone"){ gx.push([n.x, n], [n.x + n.w/2, n], [n.x + n.w, n]); gy.push([n.y, n], [n.y + n.h/2, n], [n.y + n.h, n]); } D.gx = gx.sort((a, b) => a[0] - b[0]); D.gy = gy.sort((a, b) => a[0] - b[0]); }
      const nx = lo.x + dx, ny = lo.y + dy, tol = 6 / S.view.k;
      const near = (arr, ms) => { let b = null; for(const m of ms){ let lo0 = 0, hi = arr.length; while(lo0 < hi){ const mid = (lo0 + hi) >> 1; if(arr[mid][0] <= m - tol) lo0 = mid + 1; else hi = mid; } for(let i = lo0; i < arr.length && arr[i][0] < m + tol; i++){ const d = arr[i][0] - m; if(!b || Math.abs(d) < Math.abs(b.d)) b = {d, v:arr[i][0], o:arr[i][1]}; } } return b; };
      const gbx = near(D.gx, [nx, nx + lead.w/2, nx + lead.w]), gby = near(D.gy, [ny, ny + lead.h/2, ny + lead.h]);
      const bx = gbx && {d:gbx.d, x:gbx.v, o:gbx.o}, by = gby && {d:gby.d, y:gby.v, o:gby.o};
      if(bx){ dx += bx.d; const top = Math.min(bx.o.y, lo.y + dy), bot = Math.max(bx.o.y + bx.o.h, lo.y + dy + lead.h); S.guides.push([bx.x, top - 12, bx.x, bot + 12]); }
      if(by){ dy += by.d; const l = Math.min(by.o.x, lo.x + dx), r = Math.max(by.o.x + by.o.w, lo.x + dx + lead.w); S.guides.push([l - 12, by.y, r + 12, by.y]); }
      if(!bx) dx = snapV(lo.x + dx) - lo.x;
      if(!by) dy = snapV(lo.y + dy) - lo.y;
    }
    for(const g of D.group) D.pos[g] = {x:D.orig[g].x + dx, y:D.orig[g].y + dy};
    if(D.group.length === 1 && lead && DROP_TYPES.has(lead.type) && !lead.locked && (D.ins ?? (D.ins = !hasEdges(D.id)))){ D.drop = ev.altKey ? null : dropEdgeAt({...lead, ...D.pos[D.id]}, D.id, D); S.dropHL = D.drop && D.drop.eid; }
    render(); return;
  }
  if(D.kind === "resize"){
    const n = S.nodes.get(D.id); if(!n) return; const min = D.minW || (D.minW = minNodeW(n));
    const p = {};
    if(D.dir !== "s") p.w = Math.max(min, snapV(D.ow + wx - D.wx));
    if(D.dir !== "e") p.h = Math.max(n.type === "text" ? 28 : 40, snapV(D.oh + wy - D.wy));
    D.pos = {[D.id]:p}; render(); return;
  }
  if(D.kind === "wpmove"){ D.arr[D.i] = [snapV(wx), snapV(wy)]; render(); return; }
  if(D.kind === "bend"){ D.val = snapV(D.axis === "x" ? wx : wy); render(); return; }
  if(D.kind === "qa" || D.kind === "reconnect"){ D.cur = [wx, wy]; render(); return; }
  if(D.kind === "marquee"){
    D.cx = wx; D.cy = wy;
    const x1 = Math.min(D.wx, wx), y1 = Math.min(D.wy, wy), x2 = Math.max(D.wx, wx), y2 = Math.max(D.wy, wy);
    const s = new Set(D.base);
    for(const [id,n] of S.nodes){
      const inside = n.x >= x1 && n.y >= y1 && n.x + n.w <= x2 && n.y + n.h <= y2;
      const inter = !(n.x > x2 || n.x + n.w < x1 || n.y > y2 || n.y + n.h < y1);
      if(n.type === "zone" ? inside : inter) s.add(id);
    }
    S.sel = s; render();
  }
});
/* видима частина полотна: без нижнього аркуша властивостей на телефоні */
function visibleCanvasRect(){
  const r = svg.getBoundingClientRect(), o = {left:r.left, top:r.top, right:r.right, bottom:r.bottom};
  if(S.inspOpen && !insp.hidden && getComputedStyle(insp).position === "absolute"){ const ir = insp.getBoundingClientRect(); if(ir.top < o.bottom && ir.top > o.top) o.bottom = ir.top; }
  return o;
}
function endPointer(ev){
  pts.delete(ev.pointerId); if(pts.size < 2) pinch = null;
  const D = S.drag; S.drag = null; S.guides = []; S.dropHL = null; svg.classList.remove("panning");
  if(!D){ return; }
  let [wx, wy] = toWorld(ev.clientX, ev.clientY);
  if(D.kind === "qa" || D.kind === "reconnect"){ // відпущено поза видимим полотном (над панеллю, за краєм вікна): новий блок — біля краю видимої частини
    const r = visibleCanvasRect(), s = SHAPES.process, hx = s.w/2*S.view.k + 8, hy = s.h/2*S.view.k + 8;
    if(ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) [wx, wy] = toWorld(clamp(ev.clientX, r.left + hx, Math.max(r.left + hx, r.right - hx)), clamp(ev.clientY, r.top + hy, Math.max(r.top + hy, r.bottom - hy)));
  }
  switch(D.kind){
    case "move":
      if(D.moved && D.drop && !ev.altKey && S.nodes.has(D.id)){ const ops = insertOnEdgeOps(D.drop, D.id, {...S.nodes.get(D.id), ...D.pos[D.id]}); if(ops){ commit(ops); announce("Блок вставлено в стрілку"); break; } }
      if(D.moved){ const ops = D.group.filter(g => D.pos[g] && S.nodes.get(g)).map(g => ({k:"n", id:g, data:{...S.nodes.get(g), ...D.pos[g]}})); const mv = new Map(D.group.filter(g => D.pos[g]).map(g => [g, [D.pos[g].x - D.orig[g].x, D.pos[g].y - D.orig[g].y]])); commit([...ops, ...rigidEdgeOps(mv)]); }
      else if(!D.shift && !D.fresh && S.sel.size > 1){ const g = D.alt ? [D.id] : expandGroup([D.id]); selectOnly(g.length < S.sel.size ? g : [D.id]); } // клік по групі виділяє її, повторний — лише блок
      break;
    case "resize": if(D.moved && S.nodes.has(D.id)){ const m = {...S.nodes.get(D.id), ...D.pos[D.id]}; if(m.type !== "zone") m.h = Math.max(m.h, fitH(m)); commit([{k:"n", id:D.id, data:m}]); } break; // висота — під текст, як її й видно
    case "qa": {
      if(!D.moved){ quickAdd(D.id, D.dir); break; }
      const t = nodeAt(wx, wy, new Set([D.id]));
      if(t) connect(D.id, t, D.dir, nearestAttach(P(t), wx, wy)); else quickAdd(D.id, D.dir, [wx, wy]);
      break;
    }
    case "reconnect": {
      const t = D.moved && nodeAt(wx, wy);
      const e = S.edges.get(D.id);
      if(t && e){ const other = D.end === "from" ? e.to : e.from; if(t !== other) commit([{k:"e", id:D.id, data:withPatch(e, {[D.end]:t, ...attachPatch(D.end, nearestAttach(P(t), wx, wy))})}]); }
      break;
    }
    case "wpmove": if(D.moved || D.created){ const e0 = S.edges.get(D.id); if(e0) commit([{k:"e", id:D.id, data:withPatch(e0, {wp:D.arr})}]); } break;
    case "bend": if(D.moved && D.val != null){ const e0 = S.edges.get(D.id); if(e0) commit([{k:"e", id:D.id, data:{...e0, [D.axis === "x" ? "mx" : "my"]:D.val}}]); } break;
    case "linkclick": if(!D.moved){ const n = S.nodes.get(D.id); if(n && n.link) followLink(n); } break;
    case "marquee": if(D.moved) renderInspector(true); break;
  }
  render(); if(D.kind !== "pan" && !(D.kind === "marquee" && !D.moved)) renderInspector();
}
svg.addEventListener("pointerup", endPointer);
svg.addEventListener("pointercancel", endPointer);
svg.addEventListener("wheel", ev => {
  ev.preventDefault();
  const notch = ev.deltaMode === 1 || (ev.deltaX === 0 && Math.abs(ev.deltaY) >= 50 && Number.isInteger(ev.deltaY));
  if(ev.shiftKey && !ev.ctrlKey){ stopViewAnim(); S.view.x -= ev.deltaX || ev.deltaY; viewChanged(); return; }
  if(notch){ const n = ev.deltaMode === 1 ? Math.sign(ev.deltaY) : ev.deltaY / 100; zoomAt(Math.pow(1.18, -clamp(n, -3, 3)), ev.clientX, ev.clientY); return; }
  if(ev.ctrlKey || ev.metaKey){ zoomAt(Math.exp(-clamp(ev.deltaY, -30, 30) * .012), ev.clientX, ev.clientY, true); return; }
  stopViewAnim(); S.view.x -= ev.deltaX; S.view.y -= ev.deltaY; viewChanged();
}, {passive:false});
svg.addEventListener("contextmenu", ev => {
  ev.preventDefault(); if(S.ro || S.present) return;
  const hit = partOf(document.elementFromPoint(ev.clientX, ev.clientY) || ev.target); const [wx, wy] = toWorld(ev.clientX, ev.clientY);
  const at = {clientX:ev.clientX, clientY:ev.clientY};
  if(hit.part === "node" || hit.part === "zhead"){
    if(!S.sel.has(hit.id)) selectOnly([hit.id]);
    showMenu(at, [
      {icon:"edit", label:"Редагувати текст", key:"Enter", act:() => startEdit(hit.id)},
      {icon:"link", label:"Копіювати посилання на блок", act:() => copyLink(hit.id)},
      {icon:"target", label:"Фокус: шлях від цього блока", key:"F", act:() => setFocus(hit.id)},
      {icon:"pointer", label:"Виділити схожі…", act:() => similarMenu(at)},
      ...(S.sel.size > 1 ? [{icon:"copy", label:"Зберегти виділене як фрагмент", act:saveFragment}] : []),
      {icon:"copy", label:"Дублювати", key:"Ctrl D", act:duplicateSel},
      ...(S.sel.size > 1 ? [{icon:"layout", label:"Згрупувати", key:"Ctrl G", act:groupSel}] : []),
      ...([...S.sel].some(id => (S.nodes.get(id) || {}).group) ? [{icon:"layout", label:"Розгрупувати", key:"Ctrl ⇧ G", act:ungroupSel}] : []),
      {icon:[...S.sel].every(id => isLocked(id)) ? "unlock" : "lock", label:[...S.sel].every(id => isLocked(id)) ? "Розблокувати" : "Заблокувати", act:toggleLockSel},
      {icon:"front", label:"На передній план", act:() => zorder(1)},
      {icon:"backz", label:"На задній план", act:() => zorder(-1)},
      {sep:true},
      {icon:"trash", label:"Видалити", key:"Del", danger:true, act:deleteSel}
    ]);
  } else if(hit.part === "edge"){
    selectOnly([], hit.id);
    showMenu(at, [{icon:"edit", label:"Підпис", act:() => startEdit(hit.id, "label")}, {icon:"trash", label:"Видалити зв'язок", danger:true, act:deleteSel}]);
  } else {
    showMenu(at, [{icon:"search", label:"Швидко додати…", key:"/", act:() => quickShape([wx, wy])}, {icon:"list", label:"Вставити список кроків…", act:() => pasteListDialog([wx, wy])}, {icon:"copy", label:"Вставити фрагмент…", act:() => fragmentsMenu(null, [wx, wy])}, {sep:true}, {mh:"Додати тут"}, ...SHAPE_KEYS.map((k, i) => ({icon:"s_" + k, label:SHAPES[k].label, key:String(i+1), act:() => addNodeAt(k, wx, wy, true)})),
      ...(S.clip ? [{sep:true}, {icon:"copy", label:"Вставити", key:"Ctrl V", act:() => paste([wx, wy])}] : [])]);
  }
});

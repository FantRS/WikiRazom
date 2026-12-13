/* ===================== geometry ===================== */
/* P(id): геометрія блока з урахуванням перетягування/анімації й висоти під текст.
   Результат запам'ятовується, доки не змінився сам блок або його тимчасове зміщення */
const pmemo = new Map();
function P(id){
  const n = S.nodes.get(id); if(!n) return null;
  const o = (S.drag && S.drag.pos && S.drag.pos[id]) || (S.anim && S.anim[id]) || null;
  const m = pmemo.get(id);
  if(m && m.n === n && m.o === o && m.ox === (o && o.x) && m.oy === (o && o.y) && m.ow === (o && o.w) && m.oh === (o && o.h) && m.x === n.x && m.y === n.y && m.w === n.w && m.h === n.h && m.t === n.text && m.fs === n.fs && m.who === n.who && m.type === n.type) return m.r;
  const r = P0(n, o);
  if(pmemo.size > 50000) pmemo.clear();
  pmemo.set(id, {n, o, ox:o && o.x, oy:o && o.y, ow:o && o.w, oh:o && o.h, x:n.x, y:n.y, w:n.w, h:n.h, t:n.text, fs:n.fs, who:n.who, type:n.type, r});
  return r;
}
/* прогрів геометрії великої схеми в простої: P() блоків поза екраном рахується шматками в requestIdleCallback, щоб перший кадр
   перетягування (сітка перешкод з усіх блоків) чи панорами після відкриття або завантаження шрифтів не міряв тисячі текстів за раз */
let warmIt = null, warmSrc = null, warmT = 0;
function warmP(){
  if(warmT || S.nodes.size < 250 || pmemo.size >= S.nodes.size || typeof requestIdleCallback !== "function") return;
  const step = dl => {
    warmT = 0; if(S.drag || S.anim) return warmP();
    if(warmSrc !== S.nodes){ warmSrc = S.nodes; warmIt = S.nodes.keys(); }
    while(dl.timeRemaining() > 2){ const x = warmIt.next(); if(x.done){ warmSrc = null; return; } P(x.value); }
    warmT = requestIdleCallback(step, {timeout:2000});
  };
  warmT = requestIdleCallback(step, {timeout:2000});
}
function P0(n, o){
  let r = o ? {...n, ...o} : n;
  if(r.type === "decision"){ const size = r.fs || 15; const longest = Math.max(0, ...String(r.text || "").split(/[\s-]+/).map(w => mw(w, `600 ${size}px ${FONT}`))); const need = Math.ceil((longest + 8) / .62); if(need > r.w) r = {...r, w:need}; }
  if(r.type !== "zone"){ const fh = fitH(r); if(fh > r.h) r = {...r, h:fh}; }
  return r;
}
/* найменша ширина блока: найдовше слово вміщається без розриву (те саме правило, що й для ромба вище) */
function minNodeW(n){
  if(n.type === "zone") return 200;
  const size = n.fs || (n.type === "text" ? 20 : 15), weight = n.type === "text" || n.type === "terminal" || n.type === "decision" ? 600 : 500, f = `${weight} ${size}px ${FONT}`;
  const longest = Math.min(360, Math.max(0, ...String(isRich(n.text) ? plainText(n.text) : n.text || "").split(/[\s-]+/).map(w => mw(w, f)))); // дуже довге «слово» (посилання) і так ріжеться по літерах
  if(n.type === "decision") return Math.max(80, Math.ceil((longest + 8) / .62));
  if(n.type === "text") return Math.max(40, Math.ceil(longest + 12));
  const pad = n.w - textBox({...n, h:1000}).w;
  return Math.max(80, Math.ceil(longest + pad + 4));
}
function fitH(n){
  const size = n.fs || (n.type === "text" ? 20 : 15), weight = n.type === "text" || n.type === "terminal" || n.type === "decision" ? 600 : 500;
  const b = textBox({...n, h:1000});
  const lines = linesOf(n.text, size, weight, Math.max(20, b.w)).length;
  const T = (n.who && n.type !== "text" ? 22 : 0) + lines * size * 1.32;
  let need;
  switch(n.type){
    case "decision": need = T / .6 + 10; break;
    case "terminal": need = T + 18; break;
    case "io": need = T + 22; break;
    case "system": need = T + 44; break;
    case "text": need = T + 8; break;
    default: need = T + 26;
  }
  if((n.link || n.details) && n.type !== "decision") need += 10;
  return Math.ceil(need / 4) * 4;
}
function textBox(n){
  const b = textBox0(n);
  if(n.icon && n.type !== "zone" && n.type !== "text" && b.w > 90){ b.x += 24; b.w -= 24; }
  return b;
}
function textBox0(n){
  const {x, y, w, h} = n;
  switch(n.type){
    case "decision": return {x:x + w*.19, y:y + h*.2, w:w*.62, h:h*.6, al:"c"};
    case "terminal": return {x:x + 16, y:y + 6, w:w - 32, h:h - 12, al:"c"};
    case "io": { const k = Math.min(18, w*.12); return {x:x + k + 10, y:y + 8, w:w - 2*k - 20, h:h - 16, al:"c"}; }
    case "system": { const ry = Math.min(10, h*.15); return {x:x + 12, y:y + ry*2 + 4, w:w - 24, h:h - ry*3 - 8, al:"c"}; }
    case "note": return {x:x + 14, y:y + 10, w:w - 30, h:h - 20, al:"l"};
    case "text": return {x:x + 4, y:y + 2, w:w - 8, h:h - 4, al:"c"};
    case "zone": return {x:x + 14, y:y + 6, w:w - 28, h:28, al:"l"};
    default: return {x:x + 14, y:y + 10, w:w - 28, h:h - 20, al:"c"};
  }
}
function sidePt(n, side, f){
  const k = f == null || n.type === "decision" ? .5 : f;
  if(side === "left") return [n.x, n.y + n.h*k, -1, 0];
  if(side === "right") return [n.x + n.w, n.y + n.h*k, 1, 0];
  if(side === "top") return [n.x + n.w*k, n.y, 0, -1];
  return [n.x + n.w*k, n.y + n.h, 0, 1];
}
function autoSides(a, b){
  const dx = (b.x + b.w/2) - (a.x + a.w/2), dy = (b.y + b.h/2) - (a.y + a.h/2);
  if(Math.abs(dx)/(a.w + b.w) > Math.abs(dy)/(a.h + b.h)) return dx > 0 ? ["right","left"] : ["left","right"];
  return dy > 0 ? ["bottom","top"] : ["top","bottom"];
}
function roundPath(pts, r){
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for(let i = 1; i < pts.length - 1; i++){
    const p0 = pts[i-1], p = pts[i], p1 = pts[i+1];
    const l1 = Math.hypot(p[0]-p0[0], p[1]-p0[1]), l2 = Math.hypot(p1[0]-p[0], p1[1]-p[1]);
    const rr = Math.min(r, l1/2, l2/2);
    if(rr < 0.5){ d += ` L${p[0]} ${p[1]}`; continue; }
    const a = [p[0] - (p[0]-p0[0])/l1*rr, p[1] - (p[1]-p0[1])/l1*rr], b = [p[0] + (p1[0]-p[0])/l2*rr, p[1] + (p1[1]-p[1])/l2*rr];
    d += ` L${a[0]} ${a[1]} Q${p[0]} ${p[1]} ${b[0]} ${b[1]}`;
  }
  const L = pts[pts.length-1]; return d + ` L${L[0]} ${L[1]}`;
}
function polyMid(pts){
  let tot = 0; for(let i = 1; i < pts.length; i++) tot += Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1]);
  let acc = 0, half = tot/2;
  for(let i = 1; i < pts.length; i++){
    const l = Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1]);
    if(acc + l >= half){ const t = (half - acc)/(l || 1); return [pts[i-1][0] + (pts[i][0]-pts[i-1][0])*t, pts[i-1][1] + (pts[i][1]-pts[i-1][1])*t]; }
    acc += l;
  }
  return pts[0];
}
/* Стрілка із закріпленими сторонами після перестановки блоків може пройти крізь власний блок (і сховати наконечник):
   тоді сторони вибираються автоматично. Для кривої — коли закріплена сторона дивиться від іншого блока */
const fixedSide = s => !!s && s !== "auto";
function edgeGeom(e, override){
  const g = edgeGeom0(e, override);
  if(!g || !e || (!fixedSide(e.fromSide) && !fixedSide(e.toSide))) return g;
  const a = override && override.from ? override.from : P(e.from), b = override && override.to ? override.to : P(e.to);
  const own = [a && !a.pt ? a : null, b && !b.pt ? b : null].filter(Boolean);
  if((e.route || "elbow") === "curve" && !(e.wp && e.wp.length)){
    if(a.pt || b.pt) return g;
    const ca = [a.x + a.w/2, a.y + a.h/2], cb = [b.x + b.w/2, b.y + b.h/2];
    const away = (n, side, from, to) => { if(!fixedSide(side)) return false; const q = sidePt(n, side); return q[2]*(to[0] - from[0]) + q[3]*(to[1] - from[1]) < 0; };
    return away(a, e.fromSide, ca, cb) || away(b, e.toSide, cb, ca) ? edgeGeom0(e, override, true) : g;
  }
  const pts = g.pts || [g.s, g.t];
  for(let i = 1; i < pts.length; i++) for(const r of own) if(segHit(pts[i-1], pts[i], r)) return edgeGeom0(e, override, true);
  return g;
}
function edgeGeom0(e, override, forceAuto){
  const a = override && override.from ? override.from : P(e.from), b = override && override.to ? override.to : P(e.to);
  if(!a || !b) return null;
  const au = autoSides(a, b);
  const s1 = !forceAuto && fixedSide(e.fromSide) ? e.fromSide : au[0], s2 = !forceAuto && fixedSide(e.toSide) ? e.toSide : au[1];
  const p1 = a.pt ? a.pt : sidePt(a, s1, forceAuto ? null : e.fp), p2 = b.pt ? b.pt : sidePt(b, s2, forceAuto ? null : e.tp);
  const route = e.route || "elbow";
  const Dm = S.drag && S.drag.kind === "move" && S.drag.pos[e.from] && S.drag.pos[e.to] ? S.drag : null; // живий перегляд: вигини їдуть разом із блоками
  if(Dm){ const ddx = Dm.pos[e.from].x - Dm.orig[e.from].x, ddy = Dm.pos[e.from].y - Dm.orig[e.from].y; if(ddx === Dm.pos[e.to].x - Dm.orig[e.to].x && ddy === Dm.pos[e.to].y - Dm.orig[e.to].y) e = shiftEdge(e, ddx, ddy); }
  const Dw = S.drag, wpl = Dw && Dw.kind === "wpmove" && Dw.e === e ? Dw.arr : e.wp;
  if(wpl && wpl.length) return waypointGeom(route, p1, p2, wpl);
  if(route === "straight"){
    const dx = p2[0]-p1[0], dy = p2[1]-p1[1], L = Math.hypot(dx, dy) || 1;
    return {d:`M${p1[0]} ${p1[1]} L${p2[0]} ${p2[1]}`, mid:[(p1[0]+p2[0])/2, (p1[1]+p2[1])/2], s:[p1[0],p1[1]], sd:[-dx/L,-dy/L], t:[p2[0],p2[1]], td:[dx/L,dy/L]};
  }
  if(route === "curve"){
    const dist = Math.hypot(p2[0]-p1[0], p2[1]-p1[1]); const c = Math.max(36, Math.min(170, dist*.42));
    const c1 = [p1[0] + p1[2]*c, p1[1] + p1[3]*c], c2 = [p2[0] + p2[2]*c, p2[1] + p2[3]*c];
    const m = [.125*p1[0] + .375*c1[0] + .375*c2[0] + .125*p2[0], .125*p1[1] + .375*c1[1] + .375*c2[1] + .125*p2[1]];
    const tdx = p2[0]-c2[0], tdy = p2[1]-c2[1], tl = Math.hypot(tdx, tdy) || 1, sdx = p1[0]-c1[0], sdy = p1[1]-c1[1], sl = Math.hypot(sdx, sdy) || 1;
    return {d:`M${p1[0]} ${p1[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2[0]} ${p2[1]}`, mid:m, s:[p1[0],p1[1]], sd:[sdx/sl, sdy/sl], t:[p2[0],p2[1]], td:[tdx/tl, tdy/tl]};
  }
  const g = 24;
  const A = [p1[0] + p1[2]*g, p1[1] + p1[3]*g], B = [p2[0] + p2[2]*g, p2[1] + p2[3]*g];
  const h1 = p1[2] !== 0, h2 = p2[2] !== 0;
  const D = S.drag, dragV = D && D.kind === "bend" && D.e === e && D.val != null ? D.val : null;
  const obs = obstacles(e.from, e.to);
  const cost = pts => { let c = 0, len = 0; for(let i = 1; i < pts.length; i++){ len += Math.abs(pts[i][0]-pts[i-1][0]) + Math.abs(pts[i][1]-pts[i-1][1]); for(const r of obs) if(segHit(pts[i-1], pts[i], r)) c++; } return c*100000 + len; };
  let best = null;
  const tryPts = (mid, ax) => { const pts = [[p1[0],p1[1]], A, ...mid, B, [p2[0],p2[1]]]; const c = cost(pts); if(!best || c < best.c) best = {c, pts, ax}; };
  if(h1 && h2){
    const def = p1[2] === p2[2] ? (p1[2] > 0 ? Math.max(A[0],B[0]) : Math.min(A[0],B[0])) : (A[0]+B[0])/2;
    const fixed = dragV != null ? dragV : e.mx;
    if(fixed != null) tryPts([[fixed, A[1]], [fixed, B[1]]], "x");
    else { tryPts([[def, A[1]], [def, B[1]]], "x"); if(best.c >= 100000){ const xs = new Set([A[0], B[0]]); for(const r of obs){ xs.add(r.x - 18); xs.add(r.x + r.w + 18); } for(const x of xs) tryPts([[x, A[1]], [x, B[1]]], "x"); } }
  } else if(!h1 && !h2){
    const def = p1[3] === p2[3] ? (p1[3] > 0 ? Math.max(A[1],B[1]) : Math.min(A[1],B[1])) : (A[1]+B[1])/2;
    const fixed = dragV != null ? dragV : e.my;
    if(fixed != null) tryPts([[A[0], fixed], [B[0], fixed]], "y");
    else { tryPts([[A[0], def], [B[0], def]], "y"); if(best.c >= 100000){ const ys = new Set([A[1], B[1]]); for(const r of obs){ ys.add(r.y - 18); ys.add(r.y + r.h + 18); } for(const y of ys) tryPts([[A[0], y], [B[0], y]], "y"); } }
  } else {
    const mfix = dragV != null ? dragV : (h1 ? e.mx : e.my), ax = h1 ? "x" : "y";
    if(mfix != null) tryPts(h1 ? [[mfix, A[1]], [mfix, B[1]]] : [[A[0], mfix], [B[0], mfix]], ax);
    else tryPts(h1 ? [[B[0], A[1]]] : [[A[0], B[1]]], ax);
    if(mfix == null && best.c >= 100000){ tryPts(h1 ? [[(A[0]+B[0])/2, A[1]], [(A[0]+B[0])/2, B[1]]] : [[A[0], (A[1]+B[1])/2], [B[0], (A[1]+B[1])/2]], ax); for(const r of obs){ if(h1){ tryPts([[A[0], r.y - 18], [B[0], r.y - 18]], ax); tryPts([[A[0], r.y + r.h + 18], [B[0], r.y + r.h + 18]], ax); } else { tryPts([[r.x - 18, A[1]], [r.x - 18, B[1]]], ax); tryPts([[r.x + r.w + 18, A[1]], [r.x + r.w + 18, B[1]]], ax); } } }
  }
  let pts = best.pts;
  pts = pts.filter((p,i) => i === 0 || Math.hypot(p[0]-pts[i-1][0], p[1]-pts[i-1][1]) > .5);
  const clean = [pts[0]];
  for(let i = 1; i < pts.length - 1; i++){ const a0 = clean[clean.length-1], b0 = pts[i], c0 = pts[i+1]; if(Math.abs((b0[0]-a0[0])*(c0[1]-a0[1]) - (b0[1]-a0[1])*(c0[0]-a0[0])) > .5 || (b0[0]-a0[0])*(c0[0]-b0[0]) + (b0[1]-a0[1])*(c0[1]-b0[1]) <= 0) clean.push(b0); } // розворот назад не прибираємо: інакше зникає наконечник
  clean.push(pts[pts.length-1]);
  const n = clean.length, la = clean[n-2], lb = clean[n-1], ll = Math.hypot(lb[0]-la[0], lb[1]-la[1]) || 1, fa = clean[1], fb = clean[0], fl = Math.hypot(fb[0]-fa[0], fb[1]-fa[1]) || 1;
  let bend = null;
  if(best.ax){ const mp = best.pts[3], mq = best.pts[2]; bend = {axis:best.ax, pos:[(mp[0]+mq[0])/2, (mp[1]+mq[1])/2]}; }
  return {d:roundPath(clean, 10), mid:polyMid(clean), s:clean[0], sd:[(fb[0]-fa[0])/fl, (fb[1]-fa[1])/fl], t:lb, td:[(lb[0]-la[0])/ll, (lb[1]-la[1])/ll], bend, pts:clean};
}
/* Перешкоди для обходу стрілками: просторова сітка. Перебудовується лише тоді, коли змінилася геометрія блоків (набір тексту,
   що не міняє висоти, сітку не чіпає); під час перетягування — раз на початку, з нерухомих блоків, і далі не змінюється.
   Для стрілки беруться лише блоки поруч із її кінцями, а не всі блоки схеми */
let obsGrid = null, obsKey = null, obsFrame = -1;
const OBS_CELL = 320, OBS_PAD = 260;
const obsSkip = n => !n || n.type === "zone" || n.type === "text";
function buildObs(skip){
  const cells = new Map(), all = [], idx = new Map();
  for(const id of S.nodes.keys()){
    if(skip && skip(id)) continue;
    const n = P(id); if(obsSkip(n)) continue;
    idx.set(id, all.length); all.push([id, n]);
    const x1 = Math.floor(n.x / OBS_CELL), x2 = Math.floor((n.x + n.w) / OBS_CELL), y1 = Math.floor(n.y / OBS_CELL), y2 = Math.floor((n.y + n.h) / OBS_CELL);
    for(let cx = x1; cx <= x2; cx++) for(let cy = y1; cy <= y2; cy++){ const k = cx + ":" + cy; let c = cells.get(k); if(!c){ c = []; cells.set(k, c); } c.push(all.length - 1); }
  }
  return {cells, all, idx};
}
/* та сама геометрія (x, y, w, h і склад перешкод), що й у збудованій сітці: тоді сітка лишається, оновлюються лише посилання на блоки */
function sameObsGeom(G){
  let k = 0;
  for(const id of S.nodes.keys()){
    const n = P(id), i = G.idx.get(id);
    if(obsSkip(n)){ if(i !== undefined) return false; continue; }
    if(i === undefined) return false; const o = G.all[i][1];
    if(o !== n && (o.x !== n.x || o.y !== n.y || o.w !== n.w || o.h !== n.h)) return false;
    k++;
  }
  if(k !== G.all.length) return false;
  for(const a of G.all) a[1] = P(a[0]);
  return true;
}
/* кадр знає, які блоки змінилися (changes: [id, було, стало]): якщо сітка відповідала попередньому кадру, а зміни не торкаються
   геометрії (текст тієї ж висоти, колір), сітку не перевіряють цілком — лише оновлюють посилання на змінені блоки */
function obsTouch(prevVer, changes){
  const G = obsGrid; if(!G || G.drag || obsKey !== prevVer || obsKey === S.ver) return;
  for(const [, o, r] of changes){ if(!o || !r || o.x !== r.x || o.y !== r.y || o.w !== r.w || o.h !== r.h || obsSkip(o) !== obsSkip(r)) return; }
  for(const [id, , r] of changes){ const i = G.idx.get(id); if(i !== undefined) G.all[i][1] = r; }
  obsKey = S.ver;
}
function obstacleGrid(){
  const D = S.drag;
  if(D && D.kind === "move" && D.pos){ if(!obsGrid || obsGrid.drag !== D){ obsGrid = buildObs(id => !!D.orig[id]); obsGrid.drag = D; obsKey = null; } return obsGrid; }
  if((D && D.pos) || S.anim){ if(!obsGrid || obsGrid.drag || obsFrame !== S.frame){ obsGrid = buildObs(); obsKey = null; obsFrame = S.frame; } return obsGrid; }
  if(obsGrid && !obsGrid.drag && (obsKey === S.ver || sameObsGeom(obsGrid))){ obsKey = S.ver; return obsGrid; }
  obsGrid = buildObs(); obsKey = S.ver; obsFrame = S.frame;
  return obsGrid;
}
function obstacles(a, b){
  const G0 = obstacleGrid(), A = P(a), B = P(b);
  if(!A || !B || G0.all.length < 60) return G0.all.filter(([id]) => id !== a && id !== b).map(([, n]) => n);
  const x1 = Math.floor((Math.min(A.x, B.x) - OBS_PAD) / OBS_CELL), x2 = Math.floor((Math.max(A.x + A.w, B.x + B.w) + OBS_PAD) / OBS_CELL);
  const y1 = Math.floor((Math.min(A.y, B.y) - OBS_PAD) / OBS_CELL), y2 = Math.floor((Math.max(A.y + A.h, B.y + B.h) + OBS_PAD) / OBS_CELL);
  if((x2 - x1 + 1) * (y2 - y1 + 1) > G0.cells.size) return G0.all.filter(([id]) => id !== a && id !== b).map(([, n]) => n);
  const seen = new Set(), out = [];
  for(let cx = x1; cx <= x2; cx++) for(let cy = y1; cy <= y2; cy++){ const c = G0.cells.get(cx + ":" + cy); if(!c) continue; for(const i of c){ if(seen.has(i)) continue; seen.add(i); const [id, n] = G0.all[i]; if(id !== a && id !== b) out.push(n); } }
  return out;
}
function segHit(p, q, r){
  const x1 = Math.min(p[0], q[0]), x2 = Math.max(p[0], q[0]), y1 = Math.min(p[1], q[1]), y2 = Math.max(p[1], q[1]);
  return x2 > r.x + 3 && x1 < r.x + r.w - 3 && y2 > r.y + 3 && y1 < r.y + r.h - 3;
}
function toWorld(cx, cy){ const r = svg.getBoundingClientRect(); return [(cx - r.left - S.view.x)/S.view.k, (cy - r.top - S.view.y)/S.view.k]; }
function toScreen(wx, wy){ return [wx*S.view.k + S.view.x, wy*S.view.k + S.view.y]; }
/* сітка для пошуку блока під курсором: будується раз після зміни схеми; у клітинці — id у порядку вставки */
let hitG = {key:null, cells:null};
function hitGrid(){
  const key = S.ver + "|" + oid(S.nodes) + "|" + measureGen; if(hitG.key === key) return hitG;
  const cells = new Map();
  for(const id of S.nodes.keys()){ const n = P(id); if(!n || n.type === "zone") continue;
    const x1 = Math.floor(n.x / OBS_CELL), x2 = Math.floor((n.x + n.w) / OBS_CELL), y1 = Math.floor(n.y / OBS_CELL), y2 = Math.floor((n.y + n.h) / OBS_CELL);
    if((x2 - x1 + 1) * (y2 - y1 + 1) > 400){ hitG = {key, cells:null}; return hitG; } // величезний блок: простіше перебрати всі
    for(let cx = x1; cx <= x2; cx++) for(let cy = y1; cy <= y2; cy++){ const k = cx + ":" + cy; let c = cells.get(k); if(!c){ c = []; cells.set(k, c); } c.push(id); } }
  hitG = {key, cells}; return hitG;
}
/* верхній блок під точкою — без сортування: найбільший z, серед рівних — пізніший (як у порядку малювання).
   Поза перетягуванням перебираються лише блоки з клітинки сітки під точкою */
function nodeAt(wx, wy, skip){
  let best = null, bz = -Infinity;
  const G = (S.drag && S.drag.pos) || S.anim ? null : hitGrid().cells;
  for(const id of G ? (G.get(Math.floor(wx / OBS_CELL) + ":" + Math.floor(wy / OBS_CELL)) || []) : S.nodes.keys()){
    if(skip && skip.has(id)) continue;
    const n = P(id); if(!n || n.type === "zone") continue;
    if(wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h){ const z = n.z || 0; if(z >= bz){ bz = z; best = id; } }
  }
  return best;
}
/* порядок малювання (зони, потім решта; за z) запам'ятовується до зміни схеми; під час перетягування чи анімації
   порядок той самий, а геометрія береться свіжа */
let sortedMemo = {key:null, ids:null, arr:null, src:null, ins:null, ok:null}, measureGen = 0;
const zoneCmp = (a, b) => ((a[1].z||0) - (b[1].z||0)) || (b[1].w*b[1].h - a[1].w*a[1].h), restCmp = (a, b) => (a[1].z||0) - (b[1].z||0);
/* ознаки, від яких залежить порядок блока: зона чи ні, z і (для зон) площа */
const ordKey = n => n.type === "zone" ? "z" + (n.z||0) + ":" + n.w*n.h : (n.z||0);
function sortedNodes(){
  const key = S.ver + "|" + oid(S.nodes) + "|" + measureGen, live = (S.drag && S.drag.pos) || S.anim, M = sortedMemo;
  if(M.key === key){ if(!live && M.arr) return M.arr; return M.ids.map(id => [id, P(id)]); }
  // зміна тексту, кольору чи координат порядку не міняє: якщо блоки ті самі й у тому ж порядку вставки, а їхні z, вид і площа зон
  // не змінилися, береться попередній порядок без нового сортування
  let same = !!M.ids && M.src === S.nodes && M.ins.length === S.nodes.size;
  if(same){ let i = 0; for(const [id, n] of S.nodes){ if(M.ins[i] !== id || M.ok[i] !== ordKey(n)){ same = false; break; } i++; } }
  let out;
  if(same) out = M.ids.map(id => [id, P(id)]);
  else {
    const arr = [...S.nodes.keys()].map(id => [id, P(id)]);
    const zones = arr.filter(a => a[1].type === "zone").sort(zoneCmp);
    const rest = arr.filter(a => a[1].type !== "zone").sort(restCmp);
    out = zones.concat(rest);
  }
  sortedMemo = {key, ids:same ? M.ids : out.map(a => a[0]), arr:live ? null : out, src:S.nodes, ins:same ? M.ins : [...S.nodes.keys()], ok:same ? M.ok : [...S.nodes.values()].map(ordKey)};
  return out;
}
function bbox(ids){
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for(const id of ids){ const n = P(id); if(!n) continue; x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h); }
  return x1 === Infinity ? null : {x:x1, y:y1, w:x2 - x1, h:y2 - y1};
}

/* ===================== вигини стрілок і точки підключення ===================== */
/* e.wp = [[x,y],…] — проміжні точки; e.fp / e.tp (0…1) — місце виходу/входу вздовж сторони блока */
const ATTACH_FR = [.25, .5, .75];
function attachPoints(n){
  const out = [], fr = n.type === "decision" ? [.5] : ATTACH_FR;
  for(const s of ["top", "right", "bottom", "left"]) for(const f of fr){ const p = sidePt(n, s, f); out.push({side:s, f, x:p[0], y:p[1]}); }
  return out;
}
/* найближча точка підключення в межах допуску (екранних 14 px), інакше null — тоді сторона обирається автоматично */
function nearestAttach(n, wx, wy){
  const tol = 14 / S.view.k; let best = null;
  for(const a of attachPoints(n)){ const d = Math.hypot(a.x - wx, a.y - wy); if(d <= tol && (!best || d < best.d)) best = {...a, d}; }
  return best;
}
function attachPatch(end, a){
  const sk = end === "from" ? "fromSide" : "toSide", fk = end === "from" ? "fp" : "tp";
  return a ? {[sk]:a.side, [fk]:a.f === .5 ? undefined : a.f} : {[sk]:"auto", [fk]:undefined};
}
function withPatch(e, patch){ const d = {...e}; for(const [k, v] of Object.entries(patch)){ if(v === undefined) delete d[k]; else d[k] = v; } return d; }
function orthoPts(pts, startH){
  const out = [pts[0]]; let lastH = startH;
  for(let i = 1; i < pts.length; i++){
    const u = out[out.length - 1], v = pts[i];
    const alignedX = Math.abs(u[0] - v[0]) <= .5, alignedY = Math.abs(u[1] - v[1]) <= .5;
    if(!alignedX && !alignedY) out.push(lastH ? [u[0], v[1]] : [v[0], u[1]]);
    else if(!(alignedX && alignedY)) lastH = alignedY;
    out.push(v);
  }
  return out;
}
function cleanPts(pts){
  const a = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > .5), clean = [a[0]];
  for(let i = 1; i < a.length - 1; i++){ const p = clean[clean.length - 1], q = a[i], r = a[i + 1]; if(Math.abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) > .5) clean.push(q); }
  clean.push(a[a.length - 1]); return clean;
}
function polyResult(clean, r){
  const n = clean.length, la = clean[n - 2] || clean[0], lb = clean[n - 1], ll = Math.hypot(lb[0] - la[0], lb[1] - la[1]) || 1, fa = clean[1] || clean[n - 1], fb = clean[0], fl = Math.hypot(fb[0] - fa[0], fb[1] - fa[1]) || 1;
  return {d:roundPath(clean, r), mid:polyMid(clean), s:clean[0], sd:[(fb[0] - fa[0]) / fl, (fb[1] - fa[1]) / fl], t:lb, td:[(lb[0] - la[0]) / ll, (lb[1] - la[1]) / ll], pts:clean};
}
/* маршрут через задані користувачем точки */
function waypointGeom(route, p1, p2, wp){
  const stub = route !== "straight";
  const A = [p1[0] + p1[2] * 24, p1[1] + p1[3] * 24], B = [p2[0] + p2[2] * 24, p2[1] + p2[3] * 24];
  let pts = [[p1[0], p1[1]], ...(stub ? [A] : []), ...wp.map(q => [q[0], q[1]]), ...(stub ? [B] : []), [p2[0], p2[1]]];
  if(route === "elbow") pts = orthoPts(pts, p1[2] !== 0);
  const g = polyResult(cleanPts(pts), route === "straight" ? 0 : route === "curve" ? 48 : 10);
  const anchors = [[p1[0], p1[1]], ...wp, [p2[0], p2[1]]];
  g.wps = wp; g.wpMids = anchors.slice(1).map((q, i) => [(anchors[i][0] + q[0]) / 2, (anchors[i][1] + q[1]) / 2]);
  return g;
}
function polyAt(pts, t){
  let tot = 0; for(let i = 1; i < pts.length; i++) tot += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let want = tot * t, acc = 0;
  for(let i = 1; i < pts.length; i++){ const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); if(acc + l >= want){ const k = (want - acc) / (l || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]; } acc += l; }
  return pts[0];
}
function wpHandlesSVG(id, g, u){
  let o = "";
  if(g.wps) g.wps.forEach((q, i) => { o += `<circle data-part="wp" data-i="${i}" data-id="${id}" cx="${q[0]}" cy="${q[1]}" r="${6.5 * u}" fill="var(--accent)" stroke="var(--surface)" stroke-width="${2 * u}"/>`; });
  const mids = g.wpMids || (g.pts ? [polyAt(g.pts, .3)] : [[g.s[0] + (g.t[0] - g.s[0]) * .3, g.s[1] + (g.t[1] - g.s[1]) * .3]]);
  mids.forEach((q, i) => { o += `<g data-part="wpadd" data-i="${g.wpMids ? i : 0}" data-id="${id}" opacity=".85"><circle cx="${q[0]}" cy="${q[1]}" r="${5.5 * u}" fill="var(--surface)" stroke="var(--accent)" stroke-width="${1.4 * u}"/><path d="M${q[0] - 2.6 * u} ${q[1]}h${5.2 * u}M${q[0]} ${q[1] - 2.6 * u}v${5.2 * u}" stroke="var(--accent)" stroke-width="${1.4 * u}" stroke-linecap="round"/></g>`; });
  return o;
}
/* e.wp / e.mx / e.my — абсолютні координати: коли обидва кінці стрілки зсуваються разом, зсуваємо й вигини */
function shiftEdge(e, dx, dy){ const d = {...e}; if(e.wp) d.wp = e.wp.map(q => [q[0] + dx, q[1] + dy]); if(e.mx != null) d.mx = e.mx + dx; if(e.my != null) d.my = e.my + dy; return d; }
function rigidEdgeOps(moved){ const ops = []; for(const [eid, e] of S.edges){ const a = moved.get(e.from), b = moved.get(e.to); if(a && b && a[0] === b[0] && a[1] === b[1] && (a[0] || a[1]) && (e.wp || e.mx != null || e.my != null)) ops.push({k:"e", id:eid, data:shiftEdge(e, a[0], a[1])}); } return ops; }
function attachOverlay(tgt, cur, u){
  const n = P(tgt); if(!n) return ""; const hit = nearestAttach(n, cur[0], cur[1]); let o = "";
  for(const a of attachPoints(n)){ const on = hit && hit.side === a.side && hit.f === a.f; o += `<circle cx="${a.x}" cy="${a.y}" r="${(on ? 6 : 4) * u}" fill="${on ? "var(--accent)" : "var(--surface)"}" stroke="var(--accent)" stroke-width="${1.4 * u}" pointer-events="none"/>`; }
  return o;
}
function resetBends(){
  if(!S.selEdge || S.ro) return; const e = S.edges.get(S.selEdge); if(!e) return;
  commit([{k:"e", id:S.selEdge, data:withPatch(e, {wp:undefined, mx:undefined, my:undefined, fp:undefined, tp:undefined, fromSide:"auto", toSide:"auto"})}]); renderInspector(true);
}

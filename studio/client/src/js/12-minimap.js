/* ===================== minimap ===================== */
function worldBounds(){
  const live = (S.drag && S.drag.pos) || S.anim, bk = S.ver + "|" + oid(S.nodes) + "|" + measureGen;
  const b = !live && worldBounds.k === bk ? worldBounds.b : bbox(S.nodes.keys()); if(!live){ worldBounds.k = bk; worldBounds.b = b; }
  const r = viewSize();
  const v = {x:-S.view.x/S.view.k, y:-S.view.y/S.view.k, w:r.w/S.view.k, h:r.h/S.view.k};
  if(!b) return v;
  const x1 = Math.min(b.x, v.x), y1 = Math.min(b.y, v.y), x2 = Math.max(b.x + b.w, v.x + v.w), y2 = Math.max(b.y + b.h, v.y + v.h);
  return {x:x1 - 40, y:y1 - 40, w:x2 - x1 + 80, h:y2 - y1 + 80, v};
}
/* шар блоків мінікарти малюється в окреме полотно й перемальовується лише після зміни схеми чи масштабу карти;
   під час панорамування — лише копія шару й рамка видимої області */
const MINI = {key:null, c:null};
function drawMini(){
  const el = document.getElementById("mini"); if(el.hidden || !S.pid) return;
  const c = document.getElementById("miniC"), ctx = c.getContext("2d"), W = c.width, H = c.height;
  const B = worldBounds(); const s = Math.min(W / B.w, H / B.h); const ox = (W - B.w*s)/2 - B.x*s, oy = (H - B.h*s)/2 - B.y*s;
  el._map = {s, ox, oy};
  const live = (S.drag && S.drag.pos) || S.anim;
  const key = [S.ver, oid(S.nodes), measureGen, s, ox, oy, live ? S.frame : "", document.documentElement.getAttribute("data-app-theme") || ""].join("|");
  if(MINI.key !== key){
    MINI.key = key; const cs = getComputedStyle(document.documentElement);
    MINI.acc = cs.getPropertyValue("--accent").trim(); MINI.soft = cs.getPropertyValue("--accent-soft").trim();
    const L = MINI.c || (MINI.c = document.createElement("canvas")); if(L.width !== W || L.height !== H){ L.width = W; L.height = H; }
    const x = L.getContext("2d"); x.clearRect(0, 0, W, H);
    const col = new Map(), tok = v => { let r = col.get(v); if(r === undefined){ r = cs.getPropertyValue(v).trim() || "#999"; col.set(v, r); } return r; };
    for(const zone of [true, false]){
      x.globalAlpha = zone ? .7 : .85;
      for(const id of S.nodes.keys()){ const n = P(id); if(!n || (n.type === "zone") !== zone) continue;
        x.fillStyle = tok(`--k-${safeCol(colorOf(n))}-${zone ? "f" : "s"}`);
        x.fillRect(n.x*s + ox, n.y*s + oy, Math.max(2, n.w*s), Math.max(2, n.h*s)); }
    }
    x.globalAlpha = 1;
  }
  ctx.clearRect(0, 0, W, H); ctx.drawImage(MINI.c, 0, 0);
  const r = viewSize(), vx = -S.view.x/S.view.k, vy = -S.view.y/S.view.k;
  ctx.strokeStyle = MINI.acc; ctx.lineWidth = 3; ctx.fillStyle = MINI.soft;
  ctx.fillRect(vx*s + ox, vy*s + oy, r.w/S.view.k*s, r.h/S.view.k*s);
  ctx.strokeRect(vx*s + ox, vy*s + oy, r.w/S.view.k*s, r.h/S.view.k*s);
}
(function(){
  const el = $("#mini"); let down = false;
  const moveTo = ev => {
    const m = el._map; if(!m) return; const rr = el.getBoundingClientRect(), c = $("#miniC");
    const px = (ev.clientX - rr.left) * (c.width / rr.width), py = (ev.clientY - rr.top) * (c.height / rr.height);
    const wx = (px - m.ox)/m.s, wy = (py - m.oy)/m.s; const r = viewSize();
    stopViewAnim(); S.view.x = r.w/2 - wx*S.view.k; S.view.y = r.h/2 - wy*S.view.k; viewChanged();
  };
  el.addEventListener("pointerdown", ev => { down = true; el.setPointerCapture(ev.pointerId); moveTo(ev); });
  el.addEventListener("pointermove", ev => { if(down) moveTo(ev); });
  el.addEventListener("pointerup", () => { down = false; });
})();

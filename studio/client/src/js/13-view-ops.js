/* ===================== view ops ===================== */
/* view changes only move the camera: no scene rebuild, so panning and zooming stay smooth */
let vraf = 0, miniT = 0;
function viewChanged(){ if(!vraf) vraf = requestAnimationFrame(() => { vraf = 0; renderView(); }); }
function renderView(){ const t0 = performance.now(); renderView0(); perfMark("view", t0); }
function renderView0(){
  if(!S.pid) return;
  if(S.nodes.size >= CULL_MIN && sceneStale()){ renderNow(); return; } // велике зміщення: домалювати в цьому ж кадрі
  applyView(); renderOverlay(); placeEditor(); placeToolbar(); rememberView(); publishView();
  const now = performance.now();
  if(now - miniT > 90){ miniT = now; drawMini(); } else { clearTimeout(renderView.t); renderView.t = setTimeout(drawMini, 100); }
}
const KMIN = .1, KMAX = 4;
const Z = {target:null, raf:0, px:0, py:0, wx:0, wy:0};
let VA = 0;
function stopViewAnim(){ if(Z.raf) cancelAnimationFrame(Z.raf); Z.raf = 0; Z.target = null; if(VA) cancelAnimationFrame(VA); VA = 0; }
function zoomTo(k, cx, cy, instant){
  const r = svg.getBoundingClientRect(); if(cx == null){ cx = r.left + r.width/2; cy = r.top + r.height/2; }
  k = clamp(k, KMIN, KMAX);
  if(VA){ cancelAnimationFrame(VA); VA = 0; }
  const px = cx - r.left, py = cy - r.top;
  Z.px = px; Z.py = py; Z.wx = (px - S.view.x)/S.view.k; Z.wy = (py - S.view.y)/S.view.k;
  if(instant || REDUCED.matches){ if(Z.raf) cancelAnimationFrame(Z.raf); Z.raf = 0; Z.target = null; S.view = {k, x:px - Z.wx*k, y:py - Z.wy*k}; viewChanged(); return; }
  Z.target = k; if(!Z.raf) Z.raf = requestAnimationFrame(zstep);
}
function zstep(){
  Z.raf = 0; if(Z.target == null) return;
  const lk = Math.log(S.view.k), lt = Math.log(Z.target);
  const nk = Math.abs(lt - lk) < .003 ? Z.target : Math.exp(lk + (lt - lk)*.3);
  S.view = {k:nk, x:Z.px - Z.wx*nk, y:Z.py - Z.wy*nk}; renderView();
  if(nk !== Z.target) Z.raf = requestAnimationFrame(zstep); else Z.target = null;
}
function zoomAt(f, cx, cy, instant){ zoomTo((Z.target != null ? Z.target : S.view.k) * f, cx, cy, instant); }
function setZoom(k){ zoomTo(k); }
function animateView(target, dur){
  stopViewAnim();
  if(REDUCED.matches){ S.view = target; viewChanged(); return; }
  const from = {...S.view}, t0 = performance.now(); dur = dur || 280;
  const step = now => {
    const t = Math.min(1, (now - t0)/dur), e = 1 - Math.pow(1 - t, 3);
    S.view = {x:from.x + (target.x - from.x)*e, y:from.y + (target.y - from.y)*e, k:Math.exp(Math.log(from.k) + (Math.log(target.k) - Math.log(from.k))*e)};
    renderView(); VA = t < 1 ? requestAnimationFrame(step) : 0;
  };
  VA = requestAnimationFrame(step);
}
function fit(widthFirst, ids, instant){
  const b = bbox(ids || S.nodes.keys()); if(!b) return;
  const r = svg.getBoundingClientRect(); const pad = 64;
  const padL = !$("#pal").hidden && r.width > 860 && !S.ro ? 110 : pad;
  const aw = r.width - padL - pad;
  const kw = aw / b.w, kh = (r.height - pad*2) / b.h;
  let k = widthFirst ? clamp(Math.min(kw, 1), .45, 1) : clamp(Math.min(kw, kh, ids ? 1.4 : 1.1), KMIN, 2);
  if(widthFirst && kh >= kw) k = clamp(Math.min(kw, kh, 1), KMIN, 1);
  const t = {k, x:padL + (aw - b.w*k)/2 - b.x*k, y:widthFirst && b.h*k > r.height - pad*2 ? pad - b.y*k : (r.height - b.h*k)/2 - b.y*k};
  if(instant){ stopViewAnim(); S.view = t; render(); } else animateView(t);
}
function centerOn(id){ const n = P(id); if(!n) return; const r = svg.getBoundingClientRect(); const k = S.view.k < .6 ? .9 : S.view.k; animateView({k, x:r.width/2 - (n.x + n.w/2)*k, y:r.height/2 - (n.y + n.h/2)*k}); }

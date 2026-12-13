/* ===================== palette ===================== */
function renderPalette(){
  const short = {process:"Крок", decision:"Рішення", terminal:"Старт/кінець", io:"Дані", system:"Система", question:"Питання", note:"Нотатка", text:"Текст", zone:"Зона"};
  $("#pal").innerHTML = `<div class="ph">Фігури</div>` + SHAPE_KEYS.map((k, i) => (k === "note" ? "<hr>" : "") + `<button data-shape="${k}" data-tip="${SHAPES[k].label} · клавіша ${i+1}" data-tip-pos="right" aria-label="${SHAPES[k].label}">${ic("s_" + k)}<span class="pl">${short[k]}</span><span class="num">${i+1}</span></button>`).join("");
}
(function(){
  let pd = null, ghost = null;
  $("#pal").addEventListener("pointerdown", ev => {
    const b = ev.target.closest("[data-shape]"); if(!b || S.ro) return;
    ev.preventDefault(); pd = {type:b.dataset.shape, sx:ev.clientX, sy:ev.clientY, moved:false}; b.setPointerCapture(ev.pointerId);
  });
  $("#pal").addEventListener("pointermove", ev => {
    if(!pd) return;
    if(!pd.moved && Math.hypot(ev.clientX - pd.sx, ev.clientY - pd.sy) > 5){
      pd.moved = true; const s = SHAPES[pd.type];
      ghost = document.createElement("div");
      Object.assign(ghost.style, {position:"fixed", zIndex:50, pointerEvents:"none", border:"2px dashed var(--accent)", background:"var(--accent-soft)", borderRadius:pd.type === "terminal" ? "999px" : "10px", width:s.w*S.view.k + "px", height:s.h*S.view.k + "px", transform:"translate(-50%,-50%)"});
      document.body.appendChild(ghost);
    }
    if(ghost){ ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px";
      // над стрілкою — підсвітити її: відпущена фігура стане між її кінцями
      const r = svg.getBoundingClientRect(), s = SHAPES[pd.type], over = ev.clientX > r.left && ev.clientX < r.right && ev.clientY > r.top && ev.clientY < r.bottom;
      const [wx, wy] = toWorld(ev.clientX, ev.clientY), dr = over && !ev.altKey && DROP_TYPES.has(pd.type) ? dropEdgeAt({x:wx - s.w/2, y:wy - s.h/2, w:s.w, h:s.h}, null, pd) : null;
      pd.drop = dr; if((dr && dr.eid) !== S.dropHL){ S.dropHL = dr && dr.eid; renderOverlay(); } }
  });
  const end = ev => {
    if(!pd) return; const d = pd; pd = null; if(ghost){ ghost.remove(); ghost = null; } if(S.dropHL){ S.dropHL = null; renderOverlay(); }
    const r = svg.getBoundingClientRect();
    if(!d.moved){ addNodeCenter(d.type); return; }
    if(ev.clientX > r.left && ev.clientX < r.right && ev.clientY > r.top && ev.clientY < r.bottom){
      const [wx, wy] = toWorld(ev.clientX, ev.clientY);
      if(d.drop && !ev.altKey && !S.ro && !previewBlocked()){ const id = uid("n"), ops = insertOnEdgeOps(d.drop, id, makeNode(d.type, wx, wy)); if(ops){ commit(ops); selectOnly([id]); setTimeout(() => startEdit(id), 30); return; } }
      addNodeAt(d.type, wx, wy, d.type !== "zone");
    }
  };
  $("#pal").addEventListener("pointerup", end);
  // Enter / пробіл (клік без вказівника, detail 0): додати фігуру в центр і одразу редагувати текст; мишу обробляє pointerup вище
  $("#pal").addEventListener("click", ev => { const b = ev.target.closest("[data-shape]"); if(!b || S.ro || ev.detail !== 0) return; addNodeCenter(b.dataset.shape); });
  $("#pal").addEventListener("pointercancel", () => { pd = null; if(ghost){ ghost.remove(); ghost = null; } if(S.dropHL){ S.dropHL = null; renderOverlay(); } });
})();

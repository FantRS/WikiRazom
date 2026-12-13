/* ===================== inline editing ===================== */
function startEdit(id, field){
  if(S.ro || previewBlocked()) return;
  const isEdge = S.edges.has(id) && !S.nodes.has(id);
  const k = isEdge ? "e" : "n"; field = field || (isEdge ? "label" : "text");
  const item = getK(k, id); if(!item) return;
  if(item.locked){ toast("Блок заблоковано: розблокуйте його, щоб змінити текст"); return; }
  if(S.editing) finishEdit();
  { const other = S.peers.find(p => !p.sameTab && p.presence && p.presence.editing === id); if(other){ const pr = S.prof[other.by] || {}; toast((pr.name || "Хтось") + " зараз редагує цей блок: зміни можуть перезаписати одна одну"); } }
  const ta = document.createElement("textarea"); ta.className = "editor-inp"; ta.value = item[field] || ""; ta.setAttribute("aria-label", "Текст блока");
  $("#stage").appendChild(ta);
  S.editing = {k, id, field, orig:item[field] || "", el:ta};
  if(S.nroom) try{ S.nroom.presence({editing:k === "n" ? id : null}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
  placeEditor(); ta.focus(); ta.select();
  ta.addEventListener("input", () => { const cur = getK(k, id); if(!cur) return; (k === "n" ? S.nodes : S.edges).set(id, {...cur, [field]:ta.value}); bumpVer(); render(); });
  ta.addEventListener("keydown", ev => {
    ev.stopPropagation();
    if((ev.ctrlKey || ev.metaKey) && k === "n" && field === "text"){ const kk = ev.key.toLowerCase(); if(kk === "b" || kk === "i" || kk === "k"){ ev.preventDefault(); rtApply(ta, kk === "k" ? "a" : kk); return; } }
    if(ev.key === "Escape" || (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey))){ ev.preventDefault(); finishEdit(); focusCanvas(); }
    else if(ev.key === "Enter" && !ev.shiftKey && k === "e"){ ev.preventDefault(); finishEdit(); focusCanvas(); }
    else if(ev.key === "Tab" && k === "n"){ ev.preventDefault(); finishEdit(); quickAdd(id, ev.shiftKey ? "right" : "bottom"); }
  });
  ta.addEventListener("blur", () => { if(S.editing && S.editing.el === ta) finishEdit(); });
  render();
}
const COARSE_MQ = matchMedia("(pointer:coarse)");
function placeEditor(){
  const E = S.editing; if(!E) return;
  const k = S.view.k, ta = E.el;
  if(E.k === "n"){
    const n = P(E.id); if(!n){ finishEdit(true); return; }
    const b = textBox(n), size0 = (n.fs || (n.type === "text" ? 20 : 15)) * k;
    // дрібний масштаб: шрифт не менше 14 px (16 на дотиковому екрані), поле — пропорційно більше, по центру блока, від 220 px завширшки
    const size = Math.max(COARSE_MQ.matches ? 16 : 14, size0), f = size / size0;
    const bx = n.type === "zone" ? b : {x:n.x + 6, y:n.y + 6, w:n.w - 12, h:n.h - 12};
    const [cx, cy] = toScreen(bx.x + bx.w/2, bx.y + bx.h/2), sr = $("#stage").getBoundingClientRect();
    const w = Math.min(Math.max(220, bx.w*k*f), sr.width - 16), h = Math.max(34, bx.h*k*f);
    Object.assign(ta.style, {left:cx - w/2 + "px", top:cy - h/2 + "px", width:w + "px", height:h + "px", fontSize:size + "px",
      textAlign:b.al === "l" ? "left" : "center", background:`var(--k-${safeCol(colorOf(n))}-f)`, color:n.type === "text" ? "var(--ink)" : `var(--k-${safeCol(colorOf(n))}-i)`, fontWeight:n.type === "text" || n.type === "zone" ? 600 : 500});
  } else {
    const e = S.edges.get(E.id); const g = e && edgeGeom(e); if(!g){ finishEdit(true); return; }
    const lb = e.label ? edgeLabelBox(e, g) : {cx:g.mid[0], cy:g.mid[1]}, [sx, sy] = toScreen(lb.cx, lb.cy); const w = 200;
    Object.assign(ta.style, {left:sx - w/2 + "px", top:sy - 18 + "px", width:w + "px", height:"36px", fontSize:"13px", textAlign:"center", background:"var(--surface)", color:"var(--ink)"});
  }
}
function finishEdit(cancel){
  const E = S.editing; if(!E) return; S.editing = null;
  if(S.nroom) try{ S.nroom.presence({editing:null}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
  const cur = getK(E.k, E.id); const val = E.el.value; E.el.remove();
  if(!cur){ render(); return; }
  // на екран повертаємо актуальну копію (якщо хтось інший тим часом змінив текст — його версію), а не стару
  const base = (E.k === "n" ? S.allNodes : S.allEdges).get(E.id) || {...cur, [E.field]:E.orig};
  (E.k === "n" ? S.nodes : S.edges).set(E.id, base);
  if(!cancel && val !== E.orig) commit([{k:E.k, id:E.id, data:{...base, [E.field]:val}}]);
  else render();
  renderInspector(true);
}
/* фіксує все, що набрано, але ще не збережено (поле на полотні й поле панелі властивостей) */
function flushEdits(){ if(S.editing) finishEdit(); const a = document.activeElement; if(a && a !== document.body && a.closest && a.closest("#insp")) a.blur(); }

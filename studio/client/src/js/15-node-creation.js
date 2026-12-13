/* ===================== node creation ===================== */
const snapV = v => S.snapOn ? Math.round(v / 8) * 8 : Math.round(v);
function makeNode(type, cx, cy, extra){
  const s = SHAPES[type] || SHAPES.process;
  return {type, text:s.text, who:"", x:snapV(cx - s.w/2), y:snapV(cy - s.h/2), w:s.w, h:s.h, ...(S.sheet ? {sheet:S.sheet} : {}), ...(extra || {})};
}
/* новий блок у зоні (доріжці), що за межі зони виходить: зона росте в тому ж записі (з полем 24 px) */
function zoneGrowOps(n, px, py){
  if(n.type === "zone") return [];
  const f = P0(n), pad = 24, inZ = (x, y) => { let best = null; for(const [id, z] of S.nodes) if(z.type === "zone" && x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h && (!best || z.w * z.h < best[1].w * best[1].h)) best = [id, z]; return best; };
  // центр нового блока вже в іншій зоні (сусідня доріжка) — росте саме вона, а не зона вихідного блока
  const best = inZ(f.x + f.w/2, f.y + f.h/2) || inZ(px, py);
  if(!best || best[1].locked) return [];
  const [zid, z] = best;
  const x1 = Math.min(z.x, f.x - pad), y1 = Math.min(z.y, f.y - pad), x2 = Math.max(z.x + z.w, f.x + f.w + pad), y2 = Math.max(z.y + z.h, f.y + f.h + pad);
  return x1 === z.x && y1 === z.y && x2 === z.x + z.w && y2 === z.y + z.h ? [] : [{k:"n", id:zid, data:{...z, x:x1, y:y1, w:x2 - x1, h:y2 - y1}}];
}
function addNodeAt(type, wx, wy, edit){
  if(S.ro) return null;
  const id = uid("n"); const n = makeNode(type, wx, wy);
  if(type === "zone") n.z = -1;
  commit([{k:"n", id, data:n}, ...zoneGrowOps(n, wx, wy)]);
  selectOnly([id]);
  if(edit) setTimeout(() => startEdit(id), 30);
  return id;
}
function addNodeCenter(type){
  const r = svg.getBoundingClientRect(); const [cx, cy] = toWorld(r.left + r.width/2, r.top + r.height/2);
  let x = cx, y = cy; for(let i = 0; i < 20 && nodeAt(x, y); i++){ x += 24; y += 24; }
  return addNodeAt(type, x, y, true);
}
/* o (необов'язково): {type, text, label, ops — додаткові зміни в тому ж записі, quiet — без виділення й редагування}; повертає id нового блока */
function quickAdd(srcId, dir, atW, o){
  const a = S.nodes.get(srcId); if(!a) return; o = o || {};
  const type = o.type || (a.type === "decision" || a.type === "terminal" || a.type === "text" || a.type === "note" || a.type === "question" ? "process" : a.type);
  const s = SHAPES[type]; const gap = 72;
  let cx, cy;
  if(atW){ [cx, cy] = atW; }
  else {
    if(dir === "right"){ cx = a.x + a.w + gap + s.w/2; cy = a.y + a.h/2; }
    else if(dir === "left"){ cx = a.x - gap - s.w/2; cy = a.y + a.h/2; }
    else if(dir === "top"){ cx = a.x + a.w/2; cy = a.y - gap - s.h/2; }
    else { cx = a.x + a.w/2; cy = a.y + a.h + gap + s.h/2; }
    for(let i = 0; i < 12; i++){
      const hit = [...S.nodes.values()].some(n => n.type !== "zone" && !(cx + s.w/2 < n.x - 8 || cx - s.w/2 > n.x + n.w + 8 || cy + s.h/2 < n.y - 8 || cy - s.h/2 > n.y + n.h + 8));
      if(!hit) break;
      if(dir === "left" || dir === "right") cy += s.h + 32; else cx += s.w + 40;
    }
  }
  const id = uid("n"), eid = uid("e");
  const n = makeNode(type, cx, cy, {...(a.who && type !== "terminal" ? {who:a.who} : {}), ...(o.text ? {text:o.text} : {})});
  if(!atW){ if(dir === "left" || dir === "right") n.y = a.y + a.h/2 - n.h/2; if(!atW && (dir === "top" || dir === "bottom") && Math.abs(cx - (a.x + a.w/2)) < 1) n.x = a.x + a.w/2 - n.w/2; }
  const sp = atW || [a.x + a.w/2, a.y + a.h/2];
  commit([{k:"n", id, data:n}, ...zoneGrowOps(n, sp[0], sp[1]), ...(o.ops || []), {k:"e", id:eid, data:makeEdge(srcId, id, {label:o.label != null ? o.label : autoLabel(srcId)})}]); // сторони — автоматично: після перестановки блоків стрілка не піде крізь них
  if(!o.quiet){ selectOnly([id]); setTimeout(() => startEdit(id), 30); }
  return id;
}
function autoLabel(from){
  const a = S.nodes.get(from); if(!a || a.type !== "decision") return "";
  const labels = [...S.edges.values()].filter(e => e.from === from).map(e => (e.label || "").trim().toLowerCase());
  if(!labels.includes("так")) return "так"; if(!labels.includes("ні")) return "ні"; return "";
}
function connect(from, to, fromSide, att){
  if(from === to) return;
  for(const e of S.edges.values()) if(e.from === from && e.to === to){ toast("Ці блоки вже з'єднані"); return; }
  const id = uid("e");
  commit([{k:"e", id, data:makeEdge(from, to, {label:autoLabel(from), fromSide:att ? fromSide || "auto" : "auto", toSide:att ? att.side : "auto", ...(att && att.f !== .5 ? {tp:att.f} : {})})}]);
  selectOnly([], id);
}

/* ===================== persistence ops ===================== */
const getK = (k, id) => (k === "n" ? S.nodes : S.edges).get(id);
const isPlain = v => v && typeof v === "object" && !Array.isArray(v);
/* Різниця між двома версіями документа: лише змінені поля, видалені позначаються {__delete__:true} */
function diffDoc(a, b){
  const p = {};
  for(const k of Object.keys(b)){
    const x = a[k], y = b[k];
    if(isPlain(x) && isPlain(y)){ const d = diffDoc(x, y); if(d) p[k] = d; }
    else if(JSON.stringify(x) !== JSON.stringify(y)) p[k] = y;
  }
  for(const k of Object.keys(a)) if(!(k in b)) p[k] = {__delete__:true};
  return Object.keys(p).length ? p : null;
}
function put(k, id, data, collect){
  bumpVer();
  const all = k === "n" ? S.allNodes : S.allEdges, vis = k === "n" ? S.nodes : S.edges, prev = all.get(id);
  all[data ? "set" : "delete"](id, data);
  const show = !data ? false : k === "n" ? (data.sheet || "") === (S.sheet || "") : S.nodes.has(data.from) && S.nodes.has(data.to);
  vis[show ? "set" : "delete"](id, data);
  const path = `projects/${S.pid}/${k === "n" ? "nodes" : "edges"}`, key = path + "/" + id;
  /* Зміни йдуть полями (і на сервері, і в claude.ai): два учасники, що правлять різні поля одного блока, не затирають
     один одного, а зміна блока, який хтось уже видалив, не воскрешає його */
  const patch = data && prev ? diffDoc(prev, data) : undefined;
  if(patch === null){ touchMeta(); return; }
  if(collect){ collect.push(!data ? {op:"delete", col:path, id} : patch ? {op:"update", col:path, id, data:patch} : {op:"set", col:path, id, data}); touchMeta(); return; }
  enqueueOp(!data ? {op:"delete", col:path, id} : patch ? {op:"update", col:path, id, data:patch} : {op:"set", col:path, id, data}, key);
  touchMeta();
}
/* Ребра видно лише тоді, коли обидва кінці є на поточному аркуші */
function fixEdges(){ for(const [id, e] of S.allEdges){ const show = S.nodes.has(e.from) && S.nodes.has(e.to); if(show !== S.edges.has(id)){ if(show) S.edges.set(id, e); else S.edges.delete(id); } } }
function commit(ops, noUndo, opts){
  if(S.ro || !S.pid || !ops.length) return;
  if(previewBlocked()) return;
  opts = opts || {};
  if(!opts.force) ops = lockFilter(ops);
  if(!ops.length) return;
  // створення блока без типу (напр. resize блока, який уже видалив хтось інший) відкидаємо: це був би «фантом» без координат
  ops = ops.filter(o => !(o.data && o.k === "n" && !S.allNodes.has(o.id) && !o.data.type) && !(o.data && o.k === "e" && (!o.data.from || !o.data.to)));
  if(!ops.length) return;
  for(const o of ops) if(o.data) o.data = o.k === "n" ? cleanNode(o.data) : cleanEdge(o.data);
  if(!opts.keepSheet) for(const o of ops) if(o.k === "n" && o.data && !S.allNodes.has(o.id)){ if(S.sheet) o.data.sheet = S.sheet; else delete o.data.sheet; }
  const rec = ops.map(o => ({k:o.k, id:o.id, before:clone((o.k === "n" ? S.allNodes : S.allEdges).get(o.id)), after:clone(o.data)}));
  const coll = SELF && ops.length > 1 ? [] : null; // зміна кількох блоків (зсув стрілками, вставка) іде одним пакетом, а не запитом на кожен блок
  ops.forEach(o => put(o.k, o.id, o.data, coll)); fixEdges();
  if(coll && coll.length) writeBatch(coll, "batch/" + S.pid);
  if(!noUndo){ S.undo.push(rec); if(S.undo.length > 200) S.undo.shift(); S.redo = []; }
  logChange(rec);
  pruneSel(); render(); renderInspector(); updateDock();
}
/* Скасування повертає лише ті поля, які змінила ця дія: чужі правки, зроблені після неї, не затираються */
function invertRec(r, undoing){
  const from = undoing ? r.after : r.before, to = undoing ? r.before : r.after;
  const cur = (r.k === "n" ? S.allNodes : S.allEdges).get(r.id);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if(from && to){
    if(!cur) return {skip:true};                     // блок уже видалив хтось інший: не воскрешаємо
    const d = {...cur};
    // поле повертаємо, лише якщо воно досі таке, яким його зробила ця дія: новіша чужа правка того ж поля лишається
    for(const k of new Set([...Object.keys(from), ...Object.keys(to)])) if(!same(from[k], to[k]) && same(cur[k], from[k])){ if(k in to) d[k] = to[k]; else delete d[k]; }
    if(same(d, cur)) return {skip:true};
    if(r.k === "n" && cur.locked && d.locked) return {skip:true}; // заблокований іншим учасником
    return {data:d};
  }
  if(!from && to){                                                       // повернення видаленого
    if(r.k === "n" && cur) return {skip:true};
    if(r.k === "e" && !(S.allNodes.has(to.from) && S.allNodes.has(to.to))) return {skip:true}; // кінця стрілки вже немає
    return {data:to};
  }
  return {data:null};                                                    // видалення створеного
}
function stepHistory(rec, undoing){
  const ord = undoing ? rec.slice().reverse() : rec.slice(); const list = [...ord.filter(r => r.k === "n"), ...ord.filter(r => r.k !== "n")]; // спершу блоки, потім стрілки
  const coll = SELF && list.length > 1 ? [] : null;
  const goneNodes = new Set();
  for(const r of list){ const x = invertRec(r, undoing); if(x.skip) continue; put(r.k, r.id, x.data, coll); if(r.k === "n" && !x.data) goneNodes.add(r.id); }
  // блок зник — стрілки до нього (зокрема додані іншими учасниками) теж прибираємо, щоб не лишалося «стрілок у нікуди»
  if(goneNodes.size) for(const [eid, e] of [...S.allEdges]) if(goneNodes.has(e.from) || goneNodes.has(e.to)) put("e", eid, null, coll);
  if(coll && coll.length) writeBatch(coll, "batch/" + S.pid);
  fixEdges();
}
/* Режими, у яких схему не можна змінювати: перегляд пропозиції, презентація, видалений проєкт */
const previewBlocked = () => {
  if(S.preview){ toast("Це попередній перегляд пропозиції. Прийміть її або закрийте перегляд, щоб редагувати"); return true; }
  if(S.present){ toast("Під час презентації схема не змінюється. Esc — вийти"); return true; }
  if(S.missing){ toast("Проєкт видалено: зміни не збережуться"); return true; }
  return false;
};
/* Історія спільна для всіх аркушів: крок, що стосується іншого аркуша, показуємо — перемикаємося на нього, щоб зміна не відбулася непомітно */
function recSheet(rec){
  const cur = S.sheet || "", shs = new Set(), recN = new Map(), known = new Set(sheetList().map(s => s.id)), sof = d => d.sheet && known.has(d.sheet) ? d.sheet : "";
  for(const r of rec) if(r.k === "n"){ recN.set(r.id, r.after || r.before); for(const d of [r.before, r.after]) if(d) shs.add(sof(d)); }
  const nodeSheet = id => { const n = S.allNodes.get(id) || recN.get(id); return n ? sof(n) : null; };
  for(const r of rec) if(r.k !== "n") for(const d of [r.before, r.after]) if(d) for(const id of [d.from, d.to]){ const sh = nodeSheet(id); if(sh !== null) shs.add(sh); }
  return shs.has(cur) || !shs.size ? cur : [...shs][0];
}
function stepAndShow(rec, undoing){
  const sh = recSheet(rec), moved = sh !== (S.sheet || "");
  if(moved) switchSheet(sh);
  stepHistory(rec, undoing);
  pruneSel(); render(); renderInspector(true); updateDock();
  if(moved){ const ids = rec.filter(r => r.k === "n" && S.nodes.has(r.id)).map(r => r.id); if(ids.length) fit(false, ids); const s = sheetList().find(x => x.id === sh); toast((undoing ? "Скасовано" : "Повторено") + " на аркуші «" + (s ? s.name : "?") + "»"); }
}
function undo(){
  if(previewBlocked()) return;
  if(S.ro) return; const rec = S.undo.pop(); if(!rec){ toast("Немає що скасовувати"); return; }
  stepAndShow(rec, true); S.redo.push(rec); updateDock();
}
function redo(){
  if(previewBlocked()) return;
  if(S.ro) return; const rec = S.redo.pop(); if(!rec){ toast("Немає що повторювати"); return; }
  stepAndShow(rec, false); S.undo.push(rec); updateDock();
}
let metaT = null, metaDirty = false;
function touchMeta(){ metaDirty = true; clearTimeout(metaT); metaT = setTimeout(flushMeta, 1500); }
function flushMeta(){
  clearTimeout(metaT); if(SELF){ metaDirty = false; return; } if(!metaDirty || !S.pid || !S.projects.has(S.pid)) { metaDirty = false; return; }
  metaDirty = false;
  const main = [...S.allNodes.values()].filter(n => !n.sheet);
  const thumb = main.slice(0, 220).map(n => [Math.round(n.x), Math.round(n.y), Math.round(n.w), Math.round(n.h), n.type, n.color || ""]);
  const patch = {updatedAt:Date.now(), nodeCount:S.allNodes.size, thumb};
  const pid = S.pid; S.projects.set(pid, {...S.projects.get(pid), ...patch});
  enqueueOp({op:"update", col:"projects", id:pid, data:patch});
}

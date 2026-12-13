/* ===================== fragments & templates ===================== */
function saveFragment(){
  if(S.ro || S.sel.size < 1) return;
  textDialog("Зберегти як фрагмент", "Фрагмент можна буде вставити в будь-який проєкт: «/» → «Вставити фрагмент» або правий клік по полотну.", "", "Зберегти", name => {
    copySel(); const id = uid("t"); const d = {kind:"fragment", name:name.trim() || "Фрагмент", at:Date.now(), nodes:clone(S.clip.nodes), edges:clone(S.clip.edges)};
    if(docBytes(d) >= 240 * 1024){ toast(`Фрагмент завеликий для збереження (${Math.round(docBytes(d) / 1024)} КБ, межа ~240 КБ). Виділіть менше блоків`); return; }
    (S.templates = S.templates || []).push({id, ...d}); enqueueOp({op:"set", col:"templates", id, data:d}); toast("Фрагмент збережено");
  });
}
function saveProjectTemplate(){
  if(S.ro) return;
  textDialog("Зберегти як шаблон проєкту", "Шаблон з'явиться у вікні «Новий проєкт».", (proj() && proj().name) || "", "Зберегти", name => {
    const id = uid("t"); const p = proj() || {}; const d = {kind:"project", name:name.trim() || "Шаблон", at:Date.now(), sheets:sheetsOf(p).map(({id, name}) => ({id, name})), rolesM:Object.fromEntries(rolesOf(p).map(({id, ...r}) => [id, r])), ...(p.mainName ? {mainName:p.mainName} : {}), ...(p.numbering ? {numbering:true} : {}), ...(p.legend ? {legend:true} : {}), ...snapshotData()};
    if(docBytes(d) >= 240 * 1024){ toast(`Схема завелика для шаблону (${Math.round(docBytes(d) / 1024)} КБ, межа ~240 КБ). Збережіть її як файл: Експорт → JSON`); return; }
    (S.templates = S.templates || []).push({id, ...d}); enqueueOp({op:"set", col:"templates", id, data:d}); toast("Шаблон збережено");
  });
}
function fragmentsMenu(anchor, at){
  const fr = (S.templates || []).filter(t => t.kind === "fragment").sort((a,b) => (b.at || 0) - (a.at || 0));
  const items = fr.length ? fr.map(t => ({icon:"copy", label:t.name, act:() => { const prev = [S.clip, S.clipMark, S.pasteN]; S.clip = {nodes:clone(t.nodes || {}), edges:clone(t.edges || {})}; S.pasteN = 0; paste(at || (() => { const r = svg.getBoundingClientRect(); return toWorld(r.left + r.width/3, r.top + r.height/3); })()); [S.clip, S.clipMark, S.pasteN] = prev; }})) : [{mh:"Фрагментів ще немає"}];
  const extra = [{sep:true}, {mh:"Керування"}, {icon:"trash", label:"Видалити фрагмент…", act:() => fr.length && showMenu(anchor || {clientX:innerWidth/2, clientY:innerHeight/3}, fr.map(t => ({icon:"trash", label:t.name, danger:true, act:() => { S.templates = S.templates.filter(x => x.id !== t.id); enqueueOp({op:"delete", col:"templates", id:t.id}); toast("Фрагмент видалено"); }})))}];
  showMenu(anchor || {clientX:innerWidth/2 - 100, clientY:innerHeight/3}, [{mh:"Вставити фрагмент"}, ...items, ...(fr.length ? extra : [{sep:true}, {mh:"Виділіть блоки → ☆ на панелі"}])]);
}

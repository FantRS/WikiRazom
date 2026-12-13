/* ===================== аркуші проєкту ===================== */
/* Усі блоки й стрілки проєкту лежать в S.allNodes/S.allEdges; S.nodes/S.edges — лише те, що на відкритому аркуші */
function applySheet(){
  const cur = S.sheet || "", pv = S.preview && previewMaps();
  // блоки з аркуша, якого вже немає (його видалили, поки хтось інший додавав туди блоки), видно на основному аркуші, а не губляться
  const known = new Set(sheetList().map(s => s.id)), sheetOf = n => n.sheet && known.has(n.sheet) ? n.sheet : "";
  S.nodes = new Map([...(pv ? pv.nodes : S.allNodes)].filter(([, n]) => sheetOf(n) === cur));
  S.edges = new Map([...(pv ? pv.edges : S.allEdges)].filter(([, e]) => S.nodes.has(e.from) && S.nodes.has(e.to)));
  bumpVer();
  // поки людина набирає текст, на екрані лишається набране; у копії даних (allNodes) — те, що справді на сервері
  const E = S.editing, vis = E && (E.k === "n" ? S.nodes : S.edges);
  if(E && vis.has(E.id)) vis.set(E.id, {...vis.get(E.id), [E.field]:E.el.value});
  if(pv){ previewDiff(); if(S.preview.banner) S.preview.banner(); }
}
function mainSheetOnly(d){
  const nodes = Object.fromEntries(Object.entries(d.nodes).filter(([, n]) => !n.sheet));
  return {nodes, edges:Object.fromEntries(Object.entries(d.edges).filter(([, e]) => nodes[e.from] && nodes[e.to]))};
}
function sheetList(){ const p = proj() || {}; return [{id:"", name:p.mainName || "Основний"}, ...sheetsOf(p)]; }
function sheetCount(id){ let n = 0; for(const x of S.allNodes.values()) if((x.sheet || "") === id) n++; return n; }
function switchSheet(id){
  id = id || ""; if(id === (S.sheet || "")) return;
  if(S.editing) finishEdit();
  if(S.present) stopPresent(); // кроки презентації — з попереднього аркуша
  if(S.diff && !S.preview){ S.diff = null; hideBanner("diff"); }
  // історію змін не скидаємо: скасування працює за id блоків незалежно від аркуша
  S.sheet = id; S.sel.clear(); S.selEdge = null; S.focusSet = null; S.filter = null; updateFilterBtn();
  applySheet();
  if(S.nodes.size) fit(false); else { const r = svg.getBoundingClientRect(); S.view = {x:r.width/2 - 300, y:r.height/2 - 200, k:1}; }
  if(S.nroom) try{ S.nroom.presence({sh:id}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
  render(); renderInspector(true); renderSheets(); updateDock();
}
/* вкладки аркушів — role=tablist з «блукаючим» tabindex: ← → Home End — між вкладками, Enter / пробіл — відкрити, F2 — перейменувати;
   «+» і «⋯ Дії з аркушем» — поза списком вкладок */
function renderSheets(){
  const el = $("#sheets"); if(!el) return;
  if(!S.pid || (S.ro && !(proj() && sheetsOf(proj()).length))){ el.hidden = true; return; }
  el.hidden = false;
  const cur = S.sheet || "", fk = focusKey(el);
  el.innerHTML = `<div class="sh-tabs" role="tablist" aria-label="Аркуші">${sheetList().map(s => `<button class="sheet" role="tab" data-sh="${esc(s.id)}" aria-selected="${s.id === cur}" tabindex="${s.id === cur ? 0 : -1}">${esc(s.name)}</button>`).join("")}</div>` +
    (S.ro ? "" : `<button class="sheet add" id="shMore" data-tip="Дії з аркушем" aria-label="Дії з аркушем" aria-haspopup="menu" aria-expanded="false">${ic("more", "sm")}</button><button class="sheet add" id="shAdd" data-tip="Новий аркуш" aria-label="Новий аркуш" aria-haspopup="menu" aria-expanded="false">${ic("plus", "sm")}</button>`);
  const tabs = $$("[data-sh]", el);
  tabs.forEach((b, i) => {
    b.addEventListener("click", () => switchSheet(b.dataset.sh));
    b.addEventListener("dblclick", () => renameSheet(b.dataset.sh));
    b.addEventListener("contextmenu", ev => { ev.preventDefault(); if(!S.ro) sheetMenu({clientX:ev.clientX, clientY:ev.clientY}, b.dataset.sh); });
    b.addEventListener("keydown", ev => {
      const j = ev.key === "ArrowRight" ? i + 1 : ev.key === "ArrowLeft" ? i - 1 : ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : null;
      if(j !== null){ ev.preventDefault(); ev.stopPropagation(); const t = tabs[(j + tabs.length) % tabs.length]; tabs.forEach(x => x.tabIndex = x === t ? 0 : -1); t.focus(); return; }
      if(ev.key === "F2" && !S.ro){ ev.preventDefault(); ev.stopPropagation(); renameSheet(b.dataset.sh); }
    });
  });
  const add = $("#shAdd", el); if(add) add.addEventListener("click", () => showMenu(add, [{mh:"Новий аркуш"}, {icon:"plus", label:"Порожній аркуш", act:() => addSheet(false)}, {icon:"copy", label:"Копія поточного аркуша", act:() => addSheet(true)}]));
  const more = $("#shMore", el); if(more) more.addEventListener("click", () => sheetMenu(more, S.sheet || ""));
  restoreFocus(el, fk);
}
function sheetMenu(at, id){
  showMenu(at, [{icon:"edit", label:"Перейменувати", key:"F2", act:() => renameSheet(id)}, {icon:"copy", label:"Дублювати аркуш", act:() => { switchSheet(id); addSheet(true); }},
    ...(id ? [{sep:true}, {icon:"trash", label:"Видалити аркуш…", danger:true, act:() => deleteSheet(id)}] : [])]);
}
function renameSheet(id){
  if(S.ro) return; const cur = sheetList().find(s => s.id === id); if(!cur) return;
  textDialog("Назва аркуша", "Наприклад: «Як є» і «Як буде».", cur.name, "Зберегти", v => {
    v = v.trim().slice(0, 40); if(!v) return;
    if(!id) updateProject(S.pid, {mainName:v}); else saveSheets(sheetsOf(proj()).map(s => s.id === id ? {...s, name:v} : s));
    renderSheets();
  });
}
function addSheet(copy){
  if(S.ro) return;
  const from = S.sheet || "", base = sheetList().find(s => s.id === from);
  textDialog(copy ? "Копія аркуша" : "Новий аркуш", copy ? "Усі блоки й стрілки поточного аркуша буде скопійовано на новий." : "Порожній аркуш у цьому проєкті.", copy ? (base ? base.name : "Аркуш") + " (копія)" : "Аркуш " + (sheetList().length + 1), "Створити", v => {
    v = v.trim().slice(0, 40); if(!v) return;
    const id = "s" + Math.random().toString(36).slice(2, 7), ops = [];
    if(copy){
      const map = {};
      const gmap = {};
      for(const [nid, n] of S.nodes){ map[nid] = uid("n"); const d = {...clone(n), sheet:id}; if(d.group) d.group = gmap[d.group] || (gmap[d.group] = uid("g")); ops.push({k:"n", id:map[nid], data:d}); }
      for(const e of S.edges.values()) ops.push({k:"e", id:uid("e"), data:{...clone(e), from:map[e.from], to:map[e.to]}});
    }
    saveSheets([...sheetsOf(proj()), {id, name:v}]);
    if(ops.length) commit(ops, true, {keepSheet:true, force:true});
    switchSheet(id);
  });
}
function deleteSheet(id){
  if(S.ro || !id) return; const s = sheetList().find(x => x.id === id); if(!s) return;
  const n = sheetCount(id);
  openModal(`<div class="dlg" role="dialog" aria-label="Видалити аркуш"><div class="dlg-h"><h2>Видалити аркуш «${esc(s.name)}»?</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div><div class="dlg-b"><p class="hint">${n ? `Разом з аркушем буде видалено ${plural(n, "блок", "блоки", "блоків")} і їхні стрілки. Скасувати це не можна.` : "Аркуш порожній."}</p></div><div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn danger solid" id="shDel">Видалити</button></div></div>`, m => {
    $(".dlg-f [data-close]", m).focus(); // небезпечна дія: фокус — на «Скасувати»
    $("#shDel", m).addEventListener("click", () => {
      closeModal();
      const dead = new Set([...S.allNodes].filter(([, x]) => x.sheet === id).map(([nid]) => nid)), ops = [];
      for(const nid of dead) ops.push({k:"n", id:nid, data:null});
      for(const [eid, e] of S.allEdges) if(dead.has(e.from) || dead.has(e.to)) ops.push({k:"e", id:eid, data:null});
      if((S.sheet || "") === id) switchSheet("");
      if(ops.length) commit(ops, true, {keepSheet:true, force:true});
      saveSheets(sheetsOf(proj()).filter(x => x.id !== id));
      renderSheets(); toast("Аркуш видалено");
    });
  });
}
/* поточний аркуш видалили (тут чи в іншій вкладці): повертаємося на основний */
function ensureSheetValid(){ if(S.sheet && S.projLoaded && proj() && !sheetList().some(s => s.id === S.sheet)) switchSheet(""); }

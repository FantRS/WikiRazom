/* ===================== versions ===================== */
function snapshotData(){ return {nodes:Object.fromEntries(S.allNodes), edges:Object.fromEntries(S.allEdges)}; }
/* Розмір документа в байтах UTF-8: сховище claude.ai приймає до 256 КБ, сервер — до 512 КБ */
const docBytes = d => new TextEncoder().encode(typeof d === "string" ? d : JSON.stringify(d)).length;
/* Версія зберігається частинами: короткий опис у versions/{id} (його завантажує кожне відкриття проєкту), сам знімок —
   у verdata/{id}_{i} (по 80 000 символів ≤ 240 КБ, читається лише для порівняння й відновлення).
   Частини й опис мають один ключ черги: опис записується останнім, тож «пошкодженої» версії без частин не буває.
   Старі версії зі знімком усередині опису ({nodes, edges}) читаються як раніше. */
const VCHUNK = 80000;
function saveVersion(name){
  const pid = S.pid, id = uid("v"), at = Date.now(), snap = snapshotData(), json = JSON.stringify(snap), key = `${pid}/ver/${id}`;
  const parts = Math.max(1, Math.ceil(json.length / VCHUNK));
  for(let i = 0; i < parts; i++) enqueueOp({op:"set", col:`projects/${pid}/verdata`, id:`${id}_${i}`, data:{v:id, i, d:json.slice(i * VCHUNK, (i + 1) * VCHUNK)}}, key);
  const meta = {name, at, chunks:parts, count:S.allNodes.size, sheets:sheetsOf(proj()).map(({id, name}) => ({id, name}))};
  S.versions.push({id, ...meta, _data:snap}); enqueueOp({op:"set", col:`projects/${pid}/versions`, id, data:meta}, key);
}
async function versionData(v){
  if(!v.chunks) return {nodes:v.nodes || {}, edges:v.edges || {}};
  if(v._data) return v._data;
  const pid = S.pid, parts = await Promise.all(Array.from({length:v.chunks}, (_, i) => col(`projects/${pid}/verdata`).doc(`${v.id}_${i}`).get()));
  if(parts.some(p => !p.exists)) throw new Error("Версія ще зберігається або пошкоджена. Спробуйте за хвилину");
  const d = JSON.parse(parts.map(p => p.data().d).join("")); v._data = d; return d;
}
function deleteVersion(v){
  const pid = S.pid; S.versions = S.versions.filter(x => x.id !== v.id);
  // спершу опис (версія зникає зі списку), потім частини — тим самим ключем, по черзі
  const key = `${pid}/ver/${v.id}`;
  enqueueOp({op:"delete", col:`projects/${pid}/versions`, id:v.id}, key);
  for(let i = 0; i < (v.chunks || 0); i++) enqueueOp({op:"delete", col:`projects/${pid}/verdata`, id:`${v.id}_${i}`}, key);
}
const versionCount = v => v.chunks ? (v.count || 0) : Object.keys(v.nodes || {}).length;
/* sheets — назви аркушів з копії/версії: аркуш, на якому лежать блоки, але якого в проєкті вже (чи ще) немає, створюється знову.
   Новий аркуш отримує новий id: сервер пам'ятає видалені аркуші (sheetsGone) і блоки зі старим id переніс би на основний */
function replaceAll(data, sheets = []){
  const ops = [], known = new Set(sheetList().map(s => s.id)), ren = new Map(), cur = proj() ? sheetsOf(proj()) : [], add = [];
  const nameOf = old => { const s = (Array.isArray(sheets) ? sheets : []).find(x => x && String(x.id) === old); return s && s.name ? String(s.name).slice(0, 40) : ""; };
  // порожній аркуш з тією самою назвою (повторний імпорт тієї ж копії, повторне відновлення версії) використовується знову, а не дублюється
  const busy = new Set(Object.values(data.nodes || {}).map(n => n && n.sheet)), free = cur.filter(s => !busy.has(s.id));
  for(const n of Object.values(data.nodes || {})) if(n && typeof n.sheet === "string" && n.sheet && !known.has(n.sheet) && !ren.has(n.sheet)){
    const name = nameOf(n.sheet), k = name ? free.findIndex(s => s.name === name) : -1;
    if(k >= 0){ ren.set(n.sheet, free[k].id); free.splice(k, 1); } else { const id = "s" + Math.random().toString(36).slice(2, 7); ren.set(n.sheet, id); add.push({id, name:name || "Аркуш " + (cur.length + add.length + 2)}); }
  }
  if(proj()){ if(add.length) saveSheets([...cur, ...add]); for(const id of ren.values()) known.add(id); }
  for(const id of S.allNodes.keys()) if(!(data.nodes && data.nodes[id])) ops.push({k:"n", id, data:null});
  for(const id of S.allEdges.keys()) if(!(data.edges && data.edges[id])) ops.push({k:"e", id, data:null});
  for(const [id,n] of Object.entries(data.nodes || {})) if(n && typeof n === "object"){ const d = {...n}; if(ren.has(d.sheet)) d.sheet = ren.get(d.sheet); if(d.sheet && !known.has(d.sheet)) delete d.sheet; ops.push({k:"n", id, data:d}); }
  for(const [id,e] of Object.entries(data.edges || {})) if(data.nodes && data.nodes[e.from] && data.nodes[e.to]) ops.push({k:"e", id, data:e});
  S.sel.clear(); S.selEdge = null; commit(ops, false, {keepSheet:true, force:true}); fit(false); renderInspector(true);
}
function openVersions(){
  const list = S.versions.slice().sort((a,b) => (b.at||0) - (a.at||0));
  openModal(`<div class="dlg" role="dialog" aria-label="Версії"><div class="dlg-h"><h2>Версії проєкту</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Зберігайте знімок перед зустріччю й після неї. Відновлення замінює схему для всіх, але його можна скасувати через Ctrl+Z.</p>
    <div class="acts edit-only" style="flex-wrap:nowrap"><input class="fld" id="vName" placeholder="Напр.: Після зустрічі зі складом"><button class="btn primary" id="vSave">Зберегти</button></div>
    <div style="display:flex;flex-direction:column;gap:8px">${list.length ? list.map(v => `<div class="vitem"><div class="meta"><div class="nm">${esc(v.name)}</div><div class="dt">${fmtDate(v.at)} · ${plural(versionCount(v), "блок", "блоки", "блоків")}</div></div><button class="btn" data-vcmp="${esc(v.id)}">Порівняти</button><button class="btn edit-only" data-v="${esc(v.id)}">Відновити</button><button class="ib edit-only" data-vdel="${esc(v.id)}" aria-label="Видалити версію">${ic("trash","sm")}</button></div>`).join("") : `<p class="hint">Збережених версій ще немає.</p>`}</div>
    <div class="lbl">Останні зміни</div><div class="clist" id="hist">${historyHTML()}</div>${SELF ? `<div class="lbl">Зміни агентів</div><div class="clist" id="csList"><p class="hint">Завантажую…</p></div>` : ""}</div></div>`, m => {
    if(SELF) loadChangesets($("#csList", m));
    $$("[data-vcmp]", m).forEach(b => b.addEventListener("click", async () => { const v = S.versions.find(x => x.id === b.dataset.vcmp); if(!v) return; try{ const d = await versionData(v); closeModal(); startDiff({...v, ...d}); }catch(e){ toast(e.message); } }));
    needProfiles((S.log || []).map(l => l.by), () => { const h = $("#hist", m); if(h) h.innerHTML = historyHTML(); });
    const save = () => {
      const name = ($("#vName", m).value || "").trim() || "Версія від " + fmtDate(Date.now());
      saveVersion(name); toast("Версію збережено"); openVersions();
    };
    $("#vSave", m)?.addEventListener("click", save);
    $("#vName", m)?.addEventListener("keydown", e => { if(e.key === "Enter") save(); });
    $$("[data-v]", m).forEach(b => b.addEventListener("click", () => {
      if(b.dataset.armed){ const v = S.versions.find(x => x.id === b.dataset.v); if(v){ versionData(v).then(d => { closeModal(); const u0 = S.undo[S.undo.length - 1]; replaceAll({nodes:clone(d.nodes || {}), edges:clone(d.edges || {})}, v.sheets); toast("Відновлено «" + v.name + "»", {action:undoAction(u0)}); }, e => toast(e.message)); } return; }
      b.dataset.armed = "1"; b.textContent = "Точно відновити?"; b.classList.add("danger");
    }));
    $$("[data-vdel]", m).forEach(b => b.addEventListener("click", () => { const v = S.versions.find(x => x.id === b.dataset.vdel); if(v) deleteVersion(v); openVersions(); }));
  });
}

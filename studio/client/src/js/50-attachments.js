/* ===================== вкладення (фото, скріншоти 1С, PDF) ===================== */
/* Сервер: файли лежать на диску, метадані в projects/{pid}/files.
   claude.ai: метадані в files, а вміст (data-URL) нарізається на шматки по ~180 тис. символів у filedata/{id}_{n}, бо документ бази не може бути більшим за 256 КіБ. */
const FILE_EXT_TYPES = {png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif", webp:"image/webp", pdf:"application/pdf", txt:"text/plain", csv:"text/csv", docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation", zip:"application/zip"};
const CHUNK = 180000, CLAUDE_FILE_LIMIT = 3 * 1048576, CLAUDE_IMG_CHARS = 1500000;
S.files = new Map(); S.fdata = new Map(); S.fcount = new Map();
function fileType(f){ const ext = (f.name.split(".").pop() || "").toLowerCase(); return FILE_EXT_TYPES[ext] || (Object.values(FILE_EXT_TYPES).includes(f.type) ? f.type : ""); }
const filesOf = nid => [...S.files].filter(([, f]) => f.node === nid).sort((a, b) => (a[1].at || 0) - (b[1].at || 0)).map(([id, f]) => ({id, ...f}));
function recountFiles(){ const m = new Map(); for(const f of S.files.values()) if(f.node) m.set(f.node, (m.get(f.node) || 0) + 1); S.fcount = m; }
const fmtSize = n => n < 1024 ? n + " Б" : n < 1048576 ? Math.round(n / 1024) + " КБ" : (n / 1048576).toFixed(1) + " МБ";
/* Збирає data-URL файла з шматків (старі вкладення без поля chunks лежать одним документом під id файла) */
async function loadFileData(pid, f){
  const n = f.chunks || 1, parts = [];
  for(let i = 0; i < n; i++){
    const d = await col(`projects/${pid}/filedata`).doc(f.chunks ? `${f.id}_${i}` : f.id).get();
    if(!d.exists) return "";
    parts.push(d.data().data);
  }
  return parts.join("");
}
async function fileURL(f){
  if(SELF) return `api/files/${encodeURIComponent(S.pid)}/${encodeURIComponent(f.id)}`;
  if(S.fdata.has(f.id)) return S.fdata.get(f.id);
  const u = await loadFileData(S.pid, f); if(u) S.fdata.set(f.id, u); return u;
}
async function shrinkImage(file){
  const bmp = await createImageBitmap(file);
  for(const [dim, q] of [[2400, .86], [2000, .84], [1600, .82], [1200, .75], [900, .68], [640, .6]]){
    const k = Math.min(1, dim / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", q); if(url.length <= CLAUDE_IMG_CHARS) return url;
  }
  return null;
}
const readDataURL = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
async function attachFiles(nid, list){
  if(S.ro || previewBlocked() || !S.allNodes.has(nid)) return;
  for(const file of list){
    const type = fileType(file);
    if(!type){ toast("Цей тип файлу не підтримується: " + file.name); continue; }
    try{
      if(SELF){
        if(file.size > 25 * 1048576){ toast(file.name + ": більше 25 МБ"); continue; }
        toast("Завантажую " + file.name + "…");
        await api("POST", `files/${encodeURIComponent(S.pid)}?name=${encodeURIComponent(file.name)}&node=${encodeURIComponent(nid)}`, await file.arrayBuffer(), {raw:true, type});
      } else {
        const id = uid("f"), pid = S.pid; let data, name = file.name, t = type;
        if(type.startsWith("image/") && type !== "image/gif"){ data = await shrinkImage(file); t = "image/jpeg"; name = name.replace(/\.\w+$/, "") + ".jpg"; }
        else if(file.size <= CLAUDE_FILE_LIMIT) data = await readDataURL(file);
        if(!data){ toast(file.name + ": завелике для версії в claude.ai (до 3 МБ). На власному сервері вкладення можуть бути до 25 МБ"); continue; }
        const chunks = Math.ceil(data.length / CHUNK), meta = {node:nid, name, type:t, size:Math.round(data.length * 3 / 4), by:S.me || null, at:Date.now(), chunks};
        S.fdata.set(id, data); S.files.set(id, meta); recountFiles(); render(); renderFilesList(nid);
        // усі частини й метадані мають один ключ: вони йдуть по черзі, а метадані останніми, тож файл з'являється в інших лише повністю
        for(let i = 0; i < chunks; i++) enqueueOp({op:"set", col:`projects/${pid}/filedata`, id:`${id}_${i}`, data:{data:data.slice(i * CHUNK, (i + 1) * CHUNK)}}, `${pid}/file/${id}`);
        enqueueOp({op:"set", col:`projects/${pid}/files`, id, data:meta}, `${pid}/file/${id}`);
      }
    }catch(e){ toast((e && e.serverMessage) || "Не вдалося додати " + file.name); }
  }
  renderFilesList(nid);
}
async function deleteFile(f){
  if(S.ro) return; const pid = S.pid;
  S.files.delete(f.id); recountFiles(); render(); renderFilesList(f.node);
  if(SELF) api("DELETE", `files/${encodeURIComponent(pid)}/${encodeURIComponent(f.id)}`).catch(sErr);
  else {
    enqueueOp({op:"delete", col:`projects/${pid}/files`, id:f.id}, `${pid}/file/${f.id}`);
    if(f.chunks) for(let i = 0; i < f.chunks; i++) enqueueOp({op:"delete", col:`projects/${pid}/filedata`, id:`${f.id}_${i}`}, `${pid}/file/${f.id}`);
    else enqueueOp({op:"delete", col:`projects/${pid}/filedata`, id:f.id}, `${pid}/file/${f.id}`);
  }
}
async function openFile(f){
  const url = await fileURL(f); if(!url){ toast("Файл недоступний"); return; }
  if(typeof f.type === "string" && f.type.startsWith("image/")){
    openModal(`<div class="dlg wide lightbox" role="dialog" aria-label="${esc(f.name)}"><div class="dlg-h"><h2>${esc(f.name)}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div><div class="dlg-b"><img src="${esc(url)}" alt="${esc(f.name)}" class="lb-img"></div></div>`);
  } else if(SELF){ window.open(url, "_blank", "noopener"); }
  else { const blob = await (await fetch(url)).blob(); saveFile(String(f.name || "файл").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 120), blob); }
}
function renderFilesList(nid){
  const box = $("#fList", insp); if(!box || S.sel.size !== 1 || [...S.sel][0] !== nid) return;
  const fs = filesOf(nid); const cnt = $("#fCount", insp); if(cnt) cnt.textContent = fs.length || "";
  box.innerHTML = fs.map(f => `<div class="fitem"><button class="fthumb" data-fopen="${esc(f.id)}" aria-label="Відкрити ${esc(f.name)}">${f.type.startsWith("image/") ? `<img data-fimg="${esc(f.id)}" alt="">` : ic("i_doc")}</button><div class="fmeta"><b title="${esc(f.name)}">${esc(f.name)}</b><span>${fmtSize(f.size || 0)}</span></div>${S.ro ? "" : `<button class="ib" data-fdel="${esc(f.id)}" aria-label="Видалити вкладення">${ic("x", "sm")}</button>`}</div>`).join("");
  fs.forEach(f => { const img = $(`[data-fimg="${CSS.escape(f.id)}"]`, box); if(img) fileURL(f).then(u => { if(u && img.isConnected) img.src = u; }).catch(() => {}); });
  $$("[data-fopen]", box).forEach(b => b.addEventListener("click", () => { const f = fs.find(x => x.id === b.dataset.fopen); if(f) openFile(f); }));
  $$("[data-fdel]", box).forEach(b => b.addEventListener("click", () => { const f = fs.find(x => x.id === b.dataset.fdel); if(f) deleteFile(f); }));
}
function bindFiles(nid){
  renderFilesList(nid);
  const add = $("#fAdd", insp);
  if(add) add.addEventListener("click", () => { const i = document.createElement("input"); i.type = "file"; i.multiple = true; i.accept = "image/*,.pdf,.txt,.csv,.docx,.xlsx,.pptx,.zip"; i.onchange = () => attachFiles(nid, [...i.files]); i.click(); });
}
function openFiles(nid){
  selectOnly([nid]); S.itab = "details"; if(!S.inspOpen) toggleInsp(true); else renderInspector(true);
  requestAnimationFrame(() => { const sec = $("#fSec", insp); if(sec) insp.scrollTo({top:insp.scrollTop + sec.getBoundingClientRect().top - insp.getBoundingClientRect().top - (($(".insp-h", insp) || {}).offsetHeight || 0), behavior:REDUCED.matches ? "auto" : "smooth"}); });
}
function fileBadge(x, y, w, n, id, cnt){
  const bx = x + w - (n.status ? 78 : 64), by = y - 8;
  return `<g data-part="fbadge" data-id="${id}"><rect x="${bx}" y="${by}" width="${cnt > 9 ? 32 : 26}" height="18" rx="6" fill="var(--k-grey-s)" stroke="var(--canvas)" stroke-width="1.5"/><path d="M${bx + 12} ${by + 5.5}l-3.6 3.6a1.7 1.7 0 0 0 2.4 2.4l4-4a3 3 0 0 0-4.2-4.2l-4 4a4.3 4.3 0 0 0 6.1 6.1" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" transform="translate(-4 -.5)"/><text x="${bx + (cnt > 9 ? 22 : 18)}" y="${by + 13}" font-family='${FONT}' font-size="11" font-weight="700" fill="#fff" text-anchor="middle" pointer-events="none">${cnt}</text></g>`;
}
/* вставка зображення з буфера та перетягування файлів на блок */
document.addEventListener("paste", ev => {
  if($("#editor").hidden || S.ro || !modal.hidden) return;
  const fs = [...(ev.clipboardData ? ev.clipboardData.files : [])]; if(!fs.length) return;
  if(S.sel.size !== 1){ toast("Виділіть блок, до якого додати вкладення"); return; }
  ev.preventDefault(); attachFiles([...S.sel][0], fs);
});
const stage = $("#stage");
stage.addEventListener("dragover", ev => { if(!S.ro && ev.dataTransfer && [...ev.dataTransfer.types].includes("Files")) ev.preventDefault(); });
stage.addEventListener("drop", ev => {
  if(S.ro || !ev.dataTransfer || !ev.dataTransfer.files.length) return; ev.preventDefault();
  const [wx, wy] = toWorld(ev.clientX, ev.clientY), nid = nodeAt(wx, wy);
  if(!nid){ toast("Скиньте файл на блок, до якого його додати"); return; }
  selectOnly([nid]); attachFiles(nid, [...ev.dataTransfer.files]);
});
/* прибирання вкладень блоків, яких уже немає (після відкриття проєкту) */
function gcFiles(){
  if(S.ro || S.gcDone === S.pid || !S.loaded.n || !S.filesLoaded) return; S.gcDone = S.pid;
  /* «сиріт» прибираємо лише через тиждень після того, як зник їхній блок (orphanAt), а не після завантаження файла:
     після Ctrl+Z блок повертається разом із вкладенням. Блок повернувся — позначку знімаємо */
  const now = Date.now(), pid = S.pid;
  const mark = (id, v) => enqueueOp({op:"update", col:`projects/${pid}/files`, id, data:{orphanAt:v || {__delete__:true}}}, `${pid}/file/${id}`);
  for(const [id, f] of [...S.files]){
    if(!f.node) continue;
    if(S.allNodes.has(f.node)){ if(f.orphanAt) mark(id, 0); }
    else if(!f.orphanAt) mark(id, now);
    else if(now - f.orphanAt > 7 * 864e5) deleteFile({id, ...f});
  }
}

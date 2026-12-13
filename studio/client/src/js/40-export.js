/* ===================== export ===================== */
function exportSVGString(){
  const b0 = bbox(S.nodes.keys()); if(!b0) return null;
  const hasLeg = !!legendSVG(); const b = hasLeg ? {...b0, y:b0.y - 60, h:b0.h + 60} : b0;
  const pad = 48, W = Math.ceil(b.w + pad*2), H = Math.ceil(b.h + pad*2);
  const sc = scene(true);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${b.x - pad} ${b.y - pad} ${W} ${H}"><rect x="${b.x - pad}" y="${b.y - pad}" width="${W}" height="${H}" fill="var(--canvas)"/>${sc.z}${sc.e}${sc.n}${sc.l}</svg>`;
  const cs = getComputedStyle(svg);
  if(((proj() && proj().style) || "") === "contrast") s = s.replace(/stroke-width="1.5"/g, 'stroke-width="2.4"');
  const vars = new Map(); // кожна змінна кольору читається зі стилів один раз, а не на кожне входження
  s = s.replace(/var\((--[a-z0-9-]+)\)/g, (m, v) => { let r = vars.get(v); if(r === undefined){ r = cs.getPropertyValue(v).trim() || "#888"; vars.set(v, r); } return r; });
  s = s.replace(/ data-(part|id|dir|end)="[^"]*"/g, "");
  return {s:wf(s), W, H};
}
async function saveFile(name, data){
  if(SELF){ await blobDownloader.save({filename:name, data:data instanceof Blob ? data : new Blob([data], {type:/\.svg$/.test(name) ? "image/svg+xml" : /\.csv$/.test(name) ? "text/csv;charset=utf-8" : /\.md$/.test(name) ? "text/markdown;charset=utf-8" : "application/json"})}); return true; }
  if(!DL){ if(typeof data === "string"){ showCopyDialog(data, "Завантаження тут недоступне: скопіюйте вміст файлу " + name); } else toast("Завантаження файлів (" + (name.split(".").pop() || "").toUpperCase() + ") у цьому перегляді недоступне: claude.ai не дозволив зберегти файл"); return false; }
  try{ await DL.save({filename:name, data}); return true; }
  catch(e){ if(e && e.code === "declined") return false; if(e && e.code === "rate_limited") toast("Зачекайте кілька секунд і спробуйте ще"); else toast("Не вдалося зберегти файл"); return false; }
}
const fname = ext => ((proj() && proj().name) || "skhema").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) + "." + ext;
/* велика схема готується секунди: спершу показуємо повідомлення (і даємо йому намалюватися), потім працюємо */
const paintFirst = () => new Promise(r => requestAnimationFrame(() => setTimeout(r)));
let exportBusy = false;
async function exportPNG(){
  if(exportBusy) return; exportBusy = true;
  try{
    toast("Готуємо зображення…"); await paintFirst();
    const r = exportSVGString(); if(!r){ toast("Схема порожня"); return; }
    // не більше 12000 px по стороні й 40 Мпікс загалом: більше полотно браузер або не створить, або забере сотні МБ пам'яті
    const scale = Math.min(2, 12000 / Math.max(r.W, r.H), Math.sqrt(40e6 / (r.W * r.H)));
    const img = new Image(); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(r.s);
    try{ await img.decode(); }catch(e){ toast("Не вдалося підготувати зображення"); return; }
    const c = document.createElement("canvas"); c.width = Math.round(r.W*scale); c.height = Math.round(r.H*scale);
    const ctx = c.getContext("2d"); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0);
    const b = await new Promise(res => { try{ c.toBlob(res, "image/png"); }catch(e){ res(null); } });
    if(b) await saveFile(fname("png"), b); else toast("Не вистачає пам'яті для такого великого зображення — спробуйте SVG");
  } finally { exportBusy = false; }
}
function toDrawio(){
  const xe = s => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\n/g,"&#xa;");
  const cs = getComputedStyle(document.documentElement); const cv = v => cs.getPropertyValue(v).trim();
  const base = {process:"rounded=1;", decision:"rhombus;", terminal:"rounded=1;arcSize=50;", io:"shape=parallelogram;perimeter=parallelogramPerimeter;fixedSize=1;size=16;", system:"shape=cylinder3;boundedLbl=1;size=10;", question:"rounded=1;dashed=1;", note:"shape=note;size=16;", text:"text;strokeColor=none;fillColor=none;fontStyle=1;fontSize=18;", zone:"rounded=1;arcSize=3;dashed=1;verticalAlign=top;align=left;spacingLeft=12;fontStyle=1;container=1;"};
  // значення з html=1: спершу HTML (жирний, курсив, списки, <br>), потім один раз екрануємо для XML-атрибута
  const hv = s => xe(String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/gm, "$1<i>$2</i>").replace(/^\s*[-•]\s+/gm, "• ").replace(/\n/g, "<br>"));
  // сторона й точка кріплення стрілки: exitX/exitY (entryX/entryY) у частках ширини й висоти блока
  const sd = (n, side, f, pre) => { if(!n || !["top", "right", "bottom", "left"].includes(side)) return ""; const k = n.type === "decision" || f == null ? .5 : Math.min(1, Math.max(0, f)); const [x, y] = side === "left" ? [0, k] : side === "right" ? [1, k] : side === "top" ? [k, 0] : [k, 1]; return `${pre}X=${+x.toFixed(3)};${pre}Y=${+y.toFixed(3)};${pre}Dx=0;${pre}Dy=0;`; };
  let cells = `<mxCell id="0"/><mxCell id="1" parent="0"/>`;
  for(const [id,n] of sortedNodes()){
    const c = colorOf(n);
    const st = base[n.type] + `whiteSpace=wrap;html=1;fillColor=${cv(`--k-${safeCol(c)}-f`)};strokeColor=${cv(`--k-${safeCol(c)}-s`)};fontColor=${cv(`--k-${safeCol(c)}-i`)};` + (n.type === "zone" ? "opacity=70;" : "");
    const val = hv((n.who ? "[" + n.who + "] " : "") + (n.text || "") + (n.status ? " (" + STATUS[n.status] + ")" : ""));
    cells += `<mxCell id="${xe(id)}" value="${val}" style="${st}" vertex="1" parent="1"><mxGeometry x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" as="geometry"/></mxCell>`;
  }
  for(const [id,e] of S.edges){
    const st = (e.route === "curve" ? "curved=1;" : e.route === "straight" ? "" : "edgeStyle=orthogonalEdgeStyle;rounded=1;") + "html=1;" + (e.style === "dashed" ? "dashed=1;" : "") + (e.style === "dotted" ? "dashed=1;dashPattern=1 4;" : "") + ((e.arrow || (e.style === "dotted" ? "none" : "end")) === "none" ? "endArrow=none;" : e.arrow === "both" ? "startArrow=classic;" : "") + sd(S.nodes.get(e.from), e.fromSide, e.fp, "exit") + sd(S.nodes.get(e.to), e.toSide, e.tp, "entry");
    const wp = Array.isArray(e.wp) && e.wp.length ? `<Array as="points">${e.wp.map(q => `<mxPoint x="${+q[0] || 0}" y="${+q[1] || 0}"/>`).join("")}</Array>` : "";
    cells += `<mxCell id="${xe(id)}" value="${hv(e.label)}" style="${st}" edge="1" parent="1" source="${xe(e.from)}" target="${xe(e.to)}"><mxGeometry relative="1" as="geometry">${wp}</mxGeometry></mxCell>`;
  }
  return `<mxGraphModel><root>${cells}</root></mxGraphModel>`;
}
async function copyText(txt, ok){
  try{ await navigator.clipboard.writeText(txt); toast(ok); return true; }catch(e){ return false; }
}
function openExport(anchor){
  showMenu(anchor, [
    {mh:"Завантажити"},
    {icon:"task", label:"Протокол зустрічі (Word, PDF)…", act:openProtocol},
    {icon:"image", label:"Зображення PNG", act:exportPNG},
    {icon:"pdf", label:"Схема у PDF (сторінки A4)", act:() => exportSchemePDF(false)},
    {icon:"pdf", label:"Схема у PDF: увесь аркуш (огляд)", act:() => exportSchemePDF(true)},
    {icon:"vector", label:"Векторне SVG", act:() => { const r = exportSVGString(); if(r) saveFile(fname("svg"), r.s); else toast("Схема порожня"); }},
    {icon:"list", label:"Таблиця процесу (CSV)…", act:openProcessTable},
    {icon:"link", label:"Копіювати посилання на проєкт", act:() => copyLink(null)},
    ...(S.ro ? [] : [{icon:"template", label:"Зберегти як шаблон проєкту…", act:saveProjectTemplate}]),
    {sep:true},
    {icon:"code", label:"Резервна копія JSON", act:() => saveFile(fname("json"), JSON.stringify(backupData(), null, 1))},
    {sep:true}, {mh:"Інші програми"},
    {icon:"copy", label:"Копіювати для draw.io", act:async () => { const x = toDrawio(); if(!(await copyText(x, "Скопійовано. У draw.io: Додатково → Редагувати діаграму → вставити"))) showCopyDialog(x, "Текст для draw.io"); }},
    ...(S.ro ? [] : [{sep:true}, {icon:"upload", label:"Імпорт з draw.io, Visio, Miro, Mermaid…", act:openImport}, {icon:"upload", label:"Імпорт JSON (замінити схему)…", act:importDialog}])
  ]);
}
function showCopyDialog(text, title){
  openModal(`<div class="dlg" role="dialog" aria-label="${esc(title)}"><div class="dlg-h"><h2>${esc(title)}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Буфер обміну тут недоступний. Скопіюйте виділений текст вручну (Ctrl+C).</p><textarea class="fld" id="cpT" rows="8" readonly></textarea></div></div>`, m => { const t = $("#cpT", m); t.value = text; t.focus(); t.select(); });
}
/* Резервна копія v2: схема всіх аркушів, назви аркушів, ролі, коментарі й налаштування проєкту.
   Стара копія ({nodes, edges}) читається так само: невідомі аркуші створюються з назвами «Аркуш N» */
function backupData(){
  const p = proj() || {};
  return {kind:"studio-project", version:2, project:{name:p.name, desc:p.desc, mainName:p.mainName, style:p.style, numbering:p.numbering, legend:p.legend}, sheets:sheetsOf(p).map(({id, name}) => ({id, name})), roles:rolesOf(p).map(({id, name, color}) => ({id, name, color})), ...snapshotData(), comments:Object.fromEntries(S.comments)};
}
function backupSummary(d){
  const nodes = Object.values(d.nodes || {}).filter(n => n && typeof n === "object"), sh = new Set(nodes.map(n => n.sheet || ""));
  const com = d.comments && typeof d.comments === "object" ? Object.values(d.comments).filter(c => c && d.nodes[c.node]).length : 0;
  return `${plural(nodes.length, "блок", "блоки", "блоків")} на ${plural(Math.max(1, sh.size), "аркуші", "аркушах", "аркушах")}, ${plural(com, "коментар", "коментарі", "коментарів")}.`;
}
function importBackup(d){
  const p = proj() || {}, arr = x => Array.isArray(x) ? x.filter(v => v && typeof v === "object" && v.id != null) : [];
  closeModal(); replaceAll({nodes:d.nodes, edges:d.edges || {}}, arr(d.sheets));
  // ролі доповнюються (за id, а роль з тією самою назвою не дублюється); налаштування — лише ті, яких у проєкті ще немає
  const roles = rolesOf(proj()), add = arr(d.roles).filter(r => typeof r.name === "string" && r.name.trim() && SEG_RE.test(String(r.id)) && !roles.some(x => x.id === String(r.id) || x.name === r.name));
  if(add.length) saveRoles([...roles, ...add.map(r => ({id:String(r.id), name:r.name.slice(0, 40), color:COLORS.includes(r.color) ? r.color : "grey"}))]);
  const pr = d.project && typeof d.project === "object" ? d.project : {}, patch = {};
  for(const k of ["desc", "mainName", "style"]) if(typeof pr[k] === "string" && pr[k] && !p[k] && (k !== "style" || ["classic", "contrast", "pastel"].includes(pr[k]))) patch[k] = pr[k].slice(0, k === "desc" ? 4000 : 40);
  for(const k of ["numbering", "legend"]) if(pr[k] === true && !p[k]) patch[k] = true;
  if(Object.keys(patch).length) updateProject(S.pid, patch);
  let nc = 0;
  if(d.comments && typeof d.comments === "object") for(const [id, c] of Object.entries(d.comments)){
    if(!c || typeof c !== "object" || !S.allNodes.has(c.node) || S.comments.has(id) || !SEG_RE.test(id)) continue;
    S.comments.set(id, c); enqueueOp({op:"set", col:`projects/${S.pid}/comments`, id, data:c}); nc++;
  }
  if(nc){ recountComments(); render(); }
  renderSheets(); renderInspector(true);
}
function importDialog(){
  openModal(`<div class="dlg" role="dialog" aria-label="Імпорт JSON"><div class="dlg-h"><h2>Імпорт JSON</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Вставте резервну копію JSON з цієї студії або виберіть файл. Поточну схему буде замінено для всіх (схему можна повернути через Ctrl+Z).</p>
    <input type="file" id="imF" accept=".json,application/json" class="fld" style="padding-top:5px"><textarea class="fld" id="imT" rows="7" placeholder='{"nodes":{…},"edges":{…}}'></textarea><p class="hint" id="imSum" hidden></p></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="imGo">Замінити схему</button></div></div>`, m => {
    const read = () => { try{ const d = JSON.parse($("#imT", m).value); return d && d.nodes && typeof d.nodes === "object" && !Array.isArray(d.nodes) ? d : null; }catch(e){ return null; } };
    const sum = () => { const d = read(), el = $("#imSum", m); el.hidden = !d; if(d) el.textContent = backupSummary(d) + " Аркуші, ролі й коментарі не скасовуються через Ctrl+Z."; };
    $("#imT", m).addEventListener("input", sum);
    $("#imF", m).addEventListener("change", e => { const f = e.target.files[0]; if(!f) return; const r = new FileReader(); r.onload = () => { $("#imT", m).value = r.result; sum(); }; r.readAsText(f); });
    $("#imGo", m).addEventListener("click", () => {
      let d; try{ d = JSON.parse($("#imT", m).value); }catch(e){ toast("Це не схоже на JSON. Перевірте, що скопійовано повністю"); return; }
      if(!d || !d.nodes || typeof d.nodes !== "object" || Array.isArray(d.nodes)){ toast("У файлі немає розділу «nodes»"); return; }
      const u0 = S.undo[S.undo.length - 1]; importBackup(d); toast("Схему імпортовано", {action:undoAction(u0)});
    });
  });
}
function openHelp(){
  /* клавіші записано як [Ctrl]+[A]: лише справжні клавіші стають <kbd>, пояснення — приглушений текст; на Mac — ⌘ і ⌥ */
  /* рядки з клавішами дій — з реєстру ACTIONS (41-keyboard), тож довідка не розходиться з палітрою команд; тут — лише прийоми мишею та жести */
  const grps = [...new Set(ACTIONS.map(a => a.grp))];
  const rows = [["Мишею та під час редагування"], ["Додати крок", "подвійний клік по полотну"], ["Додати фігуру", "[1]–[9] або перетягнути з панелі"], ["Продовжити схему", "«+» біля виділеного блока"], ["Вставити крок у стрілку", "перетягнути блок на стрілку ([Alt] — не вставляти)"], ["Кілька блоків", "[Shift]+клік або рамка мишею"], ["Без прив'язки під час перетягування", "[Alt]"],
    ["Наступний крок під час редагування", "[Tab]"], ["Готово", "[Esc] або [Ctrl]+[Enter]"], ["Посунути", "стрілки, з [Shift] — на 40 px"], ["Копіювати / вставити", "[Ctrl]+[C] / [Ctrl]+[V]"], ["Вставити список кроків", "[Ctrl]+[V] (текст зі списком)"], ["Вийти з фокуса чи фільтра", "[Esc]"],
    ...grps.flatMap(g => { const a = ACTIONS.filter(x => x.grp === g && x.key); return a.length ? [[g], ...a.map(x => [x.label, x.key])] : []; }),
    ["Перегляд мишею"], ["Масштаб", "колесо миші або щипок на тачпаді"], ["Рухати полотно", "[Пробіл]+тягнути, середня кнопка миші або [H]; на тачпаді — два пальці; на телефоні — тягнути порожнє місце"], ["Горизонтальна прокрутка", "[Shift]+колесо"],
    ["Клавіатура"], ["Полотно у фокусі", "[Tab] до полотна — і гарячі клавіші діють"], ["Додати фігуру з панелі", "[Tab] до фігури, [Enter]"], ["Меню", "[↑] / [↓], [Enter] — вибрати, [Esc] — закрити"], ["Аркуші", "[←] / [→] між вкладками, [F2] — перейменувати"], ["Кольори в панелі", "стрілки, [Enter] — вибрати"],
    ...(matchMedia("(pointer:coarse)").matches ? [["Жести"], ["Редагувати", "подвійний дотик"], ["Масштаб", "два пальці"], ["Меню блока", "довгий дотик"]] : [])];
  const keys = t => String(t).split(/(\[[^\]]+\])/).filter(Boolean).map(x => x[0] === "[" ? `<kbd class="kbd">${esc(macKeys(x.slice(1, -1)))}</kbd>` : `<span>${esc(x)}</span>`).join("");
  setTimeout(() => { const b = $("#tourAgain"); if(b) b.onclick = () => { closeModal(); startTour(true); }; }, 0);
  openModal(`<div class="dlg" role="dialog" aria-label="Гарячі клавіші"><div class="dlg-h"><h2>Гарячі клавіші та прийоми</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><button class="btn" id="tourAgain" style="align-self:flex-start">${ic("play","sm")}Пройти тур ще раз</button><div class="keys">${rows.map(r => r.length === 1 ? `<h3>${r[0]}</h3>` : `<div class="krow"><span>${esc(r[0])}</span><span class="kk">${keys(r[1])}</span></div>`).join("")}</div></div></div>`);
}

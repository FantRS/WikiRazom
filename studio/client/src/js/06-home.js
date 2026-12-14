/* ===================== home ===================== */
function showHome(){
  hideToast(); closeProject();
  $("#editor").hidden = true; $("#home").hidden = false;
  renderHome();
}
/* мініатюра: один <path> на (вид фігури, колір) замість елемента на кожен блок; результат запам'ятовується на масив thumb */
const THUMBS = new WeakMap();
function thumbSVG(p){
  const src = p && Array.isArray(p.thumb) ? p.thumb : null; let v = src && THUMBS.get(src); if(v) return v;
  const t = (src || []).filter(r => Array.isArray(r) && r.slice(0, 4).every(v => typeof v === "number" && isFinite(v)));
  if(!t.length) v = `<svg viewBox="0 0 100 60"><text x="50" y="34" text-anchor="middle" font-size="7" fill="var(--muted)" font-family="Onest, sans-serif">Порожнє полотно</text></svg>`;
  else {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for(const r of t){ x1 = Math.min(x1, r[0]); y1 = Math.min(y1, r[1]); x2 = Math.max(x2, r[0] + r[2]); y2 = Math.max(y2, r[1] + r[3]); }
    const pad = Math.max(x2 - x1, y2 - y1) * .06 + 20, f = x => +x.toFixed(1);
    // щонайменше 900×540 одиниць: схема з одного-двох блоків не роздувається на всю мініатюру
    const vw = Math.max(900, x2 - x1 + pad * 2), vh = Math.max(540, y2 - y1 + pad * 2), vx = (x1 + x2)/2 - vw/2, vy = (y1 + y2)/2 - vh/2;
    const vb = `${f(vx)} ${f(vy)} ${f(vw)} ${f(vh)}`;
    const sw = f(Math.max(2, (x2 - x1) / 160));
    let zones = ""; const G = new Map();
    for(const r of t){
      const [x, y, w, hh, type] = r, cc = safeCol(r[5] || (SHAPES[type] || SHAPES.process).color);
      if(type === "zone"){ zones += `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="${sw*6}" fill="var(--k-${cc}-f)" fill-opacity=".45" stroke="var(--k-${cc}-s)" stroke-width="${sw}" stroke-dasharray="${sw*4} ${sw*3}"/>`; continue; }
      const k = (type === "text" || type === "question" ? type : "b") + "|" + cc; let d = G.get(k) || "";
      if(type === "decision") d += `M${f(x+w/2)} ${f(y)}L${f(x+w)} ${f(y+hh/2)}L${f(x+w/2)} ${f(y+hh)}L${f(x)} ${f(y+hh/2)}Z`;
      else if(type === "text") d += `M${f(x+w*.2)} ${f(y+hh*.35)}h${f(w*.6)}v${f(hh*.3)}h${f(-w*.6)}z`;
      else if(type === "terminal" && w >= hh){ const q = f(hh/2); d += `M${f(x+q)} ${f(y)}h${f(w-hh)}a${q} ${q} 0 0 1 0 ${f(hh)}h${f(hh-w)}a${q} ${q} 0 0 1 0 ${f(-hh)}z`; }
      else d += `M${f(x)} ${f(y)}h${f(w)}v${f(hh)}h${f(-w)}z`;
      G.set(k, d);
    }
    let body = zones;
    for(const [k, d] of G){ const [kind, cc] = k.split("|");
      body += kind === "text" ? `<path d="${d}" fill="var(--k-${cc}-s)" opacity=".5"/>` : `<path d="${d}" fill="var(--k-${cc}-f)" stroke="var(--k-${cc}-s)" stroke-width="${sw}" stroke-linejoin="round"${kind === "question" ? ` stroke-dasharray="${sw*3} ${sw*2}"` : ""}/>`; }
    v = `<svg viewBox="${vb}" preserveAspectRatio="xMidYMid meet">${body}</svg>`;
  }
  if(src) THUMBS.set(src, v);
  return v;
}
/* остаточне видалення: у claude.ai — будь-хто з правом запису, на сервері — лише адміністратор (інакше сервер відповість 403) */
const canPurge = () => !S.ro && (!SELF || S.role === "admin");
function renderHome(){
  if($("#home").hidden) return;
  const grid = $("#hGrid");
  $("#hBanner").innerHTML = LIVE ? "" : `<div class="banner">Спільне сховище в цьому перегляді недоступне, тому проєкти зберігаються лише у вашому браузері й не видні колегам.</div>`;
  $("#hNew").hidden = WIKI; // у WikiRazom нову схему створює вікі (див. пояснення в порожньому стані)
  if(!S.projLoaded){ return; }
  const q = S.homeQ.trim().toLowerCase();
  const F = favs(), now = Date.now();
  // на сервері кошик чистить сам сервер (лише адміністратор може видаляти назавжди)
  if(!S.ro && !SELF) for(const [id, p] of S.projects) if(p.deletedAt && now - p.deletedAt > 30*864e5 && !S.purging.has(id)){ S.purging.add(id); S.projects.delete(id); purgeProject(id); }
  const live = [...S.projects.entries()].filter(([,p]) => !p.deletedAt), trash = [...S.projects.entries()].filter(([,p]) => p.deletedAt);
  const folders = [...new Set(live.map(([,p]) => p.folder).filter(Boolean))].sort((a,b) => a.localeCompare(b, "uk"));
  if(S.homeView === "trash" && !trash.length) S.homeView = "all";
  if(S.homeView && S.homeView.startsWith("f:") && !folders.includes(S.homeView.slice(2))) S.homeView = "all";
  const hv = S.homeView || "all";
  const tab = (v, label, n) => `<button class="chip-b" data-hv="${esc(v)}" aria-pressed="${hv === v}">${label}${n != null ? `<span class="n">${n}</span>` : ""}</button>`;
  $("#hTabs").innerHTML = tab("all", "Усі", live.length) + tab("fav", ic("star","sm") + "Вибране", live.filter(([id]) => F.has(id)).length) + folders.map(f => tab("f:" + f, ic("folder","sm") + esc(f), live.filter(([,p]) => p.folder === f).length)).join("") + (trash.length ? tab("trash", ic("trash","sm") + "Кошик", trash.length) : "");
  $$("[data-hv]", $("#hTabs")).forEach(b => b.onclick = () => { S.homeView = b.dataset.hv; renderHome(); });
  let list = (hv === "trash" ? trash : live).map(([id,p]) => ({id, ...p}))
    .filter(p => hv === "all" || hv === "trash" || (hv === "fav" ? F.has(p.id) : p.folder === hv.slice(2)))
    .filter(p => !q || (p.name || "").toLowerCase().includes(q) || (p.tags || []).some(t => t.toLowerCase().includes(q)) || (p.folder || "").toLowerCase().includes(q));
  list.sort(S.homeSort === "name" ? (a,b) => (a.name || "").localeCompare(b.name || "", "uk") : (a,b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  $("#hCount").textContent = live.length ? (WIKI ? plural(live.length, "схема", "схеми", "схем") : plural(live.length, "проєкт", "проєкти", "проєктів") + (LIVE ? " у спільному просторі" : " у цьому браузері")) : "Тут з'являться ваші схеми";
  // картки оновлюються по одній: незмінені елементи лишаються на місці (пошук і віддалені зміни не перебудовують усю сітку)
  const items = [];
  // у WikiRazom схему створює лише вікі (у своєму просторі), тож кнопок створення в студії немає
  if(!S.projects.size) items.push(["__empty", `<div class="empty-home" style="grid-column:1/-1"><h2>Ще немає жодного проєкту</h2>${WIKI ? `<p class="hint">Тут з’являться схеми з доступних вам просторів.</p>` : `<p class="hint">Створіть перший — з порожнього полотна або з шаблону.</p><button class="btn primary edit-only" data-act="new">${ic("plus")}Новий проєкт</button>`}</div>`]);
  else {
    if(!(S.ro || WIKI || hv === "trash")) items.push(["__new", `<button class="card new edit-only" data-act="new"><span class="plus">${ic("plus")}</span>Новий проєкт</button>`]);
    for(const p of list){
      const parent = p.parent && S.projects.get(p.parent);
      // картка — <article>: назва — кнопка в заголовку (розтягнута на всю картку), зірочка й «⋯» — окремі кнопки поруч, а не всередині кнопки
      const pidE = esc(p.id), fav = F.has(p.id), mid = "m-" + pidE;
      items.push(["p:" + p.id, `<article class="card${p.deletedAt ? " trashed" : ""}" data-open="${pidE}">
        <div class="thumb" aria-hidden="true">${thumbSVG(p)}</div>
        <div class="card-b"><h3 class="card-t" title="${esc(p.name || "Без назви")}"><button class="card-open" type="button" data-card="${pidE}" aria-describedby="${mid}">${esc(p.name || "Без назви")}</button></h3>
        ${parent ? `<div class="card-parent">Підсхема · ${esc(parent.name)}</div>` : ""}
        <div class="card-m" id="${mid}">${p.deletedAt ? "У кошику · залишилось " + Math.max(0, 30 - Math.floor((now - p.deletedAt)/864e5)) + " дн" : esc(ago(p.updatedAt)) + " · " + plural(p.nodeCount || 0, "блок", "блоки", "блоків")}</div>
        ${(p.tags || []).length || p.folder ? `<div class="tags">${p.folder && hv !== "f:" + p.folder ? `<span class="tag folder">${ic("folder","sm")}${esc(p.folder)}</span>` : ""}${(p.tags || []).map(t => `<span class="tag">#${esc(t)}</span>`).join("")}</div>` : ""}</div>
        ${p.deletedAt && !S.ro ? `<div class="card-acts"><button class="btn" data-restore="${pidE}">${ic("undo","sm")}Відновити</button>${canPurge() ? `<button class="btn ghost danger" data-purge="${pidE}">Видалити назавжди</button>` : ""}</div>` : ""}
        ${p.deletedAt ? "" : `<button class="star${fav ? " on" : ""}" data-fav="${pidE}" aria-pressed="${fav}" aria-label="${fav ? "Прибрати з вибраного" : "Додати у вибране"}">${ic("star","sm")}</button>`}
        <button class="ib more edit-only" data-more="${pidE}" aria-haspopup="menu" aria-label="Дії з проєктом">${ic("more")}</button></article>`]);
    }
    if(q && !list.length) items.push(["__none", `<p class="hint" style="grid-column:1/-1">Нічого не знайдено за «${esc(S.homeQ)}».</p>`]);
  }
  const fk = focusKey(grid); patchLayer(grid, HOME_CARDS, items, HOME_SCRATCH); restoreFocus(grid, fk); // зірочка після перемикання лишається у фокусі
}
const HOME_CARDS = new Map(), HOME_SCRATCH = document.createElement("div");
$("#hGrid").addEventListener("click", ev => {
  const fv = ev.target.closest("[data-fav]"); if(fv){ ev.stopPropagation(); toggleFav(fv.dataset.fav); return; }
  const rs = ev.target.closest("[data-restore]"); if(rs){ ev.stopPropagation(); updateProject(rs.dataset.restore, {deletedAt:null}); toast("Проєкт відновлено"); return; }
  const pg = ev.target.closest("[data-purge]"); if(pg){ ev.stopPropagation(); deleteDialog(pg.dataset.purge); return; }
  const more = ev.target.closest("[data-more]");
  if(more){ ev.stopPropagation(); projectMenu(more, more.dataset.more); return; }
  if(ev.target.closest("[data-act=new]")){ newProjectDialog(); return; }
  const c = ev.target.closest("[data-open]"); if(c){ const pp = S.projects.get(c.dataset.open); if(pp && pp.deletedAt){ projectMenu(c.querySelector("[data-more]") || c, c.dataset.open); return; } go(c.dataset.open); }
});
$("#hSearch").addEventListener("input", e => { S.homeQ = e.target.value; renderHome(); });
$$("#hSort button").forEach(b => b.addEventListener("click", () => { S.homeSort = b.dataset.sort; $$("#hSort button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); renderHome(); }));
$("#hNew").addEventListener("click", () => newProjectDialog());
$("#hBrand").addEventListener("click", () => go(null));

function favs(){ try{ return new Set(JSON.parse(localStorage.getItem("studio-favs") || "[]")); }catch(e){ return new Set(); } }
function toggleFav(pid){ const f = favs(); f.has(pid) ? f.delete(pid) : f.add(pid); try{ localStorage.setItem("studio-favs", JSON.stringify([...f])); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } renderHome(); }
function textDialog(title, hint, value, cta, cb){
  openModal(`<div class="dlg" role="dialog" aria-label="${esc(title)}"><div class="dlg-h"><h2>${esc(title)}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b">${hint ? `<p class="hint">${hint}</p>` : ""}<input class="fld" id="tdIn" value="${esc(value || "")}" maxlength="200"></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="tdGo">${esc(cta || "Зберегти")}</button></div></div>`, m => {
    const inp = $("#tdIn", m); inp.focus(); inp.select();
    const ok = () => { const v = inp.value; closeModal(); cb(v); };
    $("#tdGo", m).addEventListener("click", ok); inp.addEventListener("keydown", e => { if(e.key === "Enter") ok(); });
  });
}
function projectMenu(anchor, pid){
  const p = S.projects.get(pid); if(!p) return;
  if(p.deletedAt){ showMenu(anchor, [{icon:"undo", label:"Відновити", act:() => { updateProject(pid, {deletedAt:null}); toast("Проєкт відновлено"); }}, ...(canPurge() ? [{sep:true}, {icon:"trash", label:"Видалити назавжди", danger:true, act:() => deleteDialog(pid)}] : [])]); return; }
  const folders = [...new Set([...S.projects.values()].map(x => x.folder).filter(Boolean))].sort();
  showMenu(anchor, [
    {icon:"star", label:favs().has(pid) ? "Прибрати з вибраного" : "Додати у вибране", act:() => toggleFav(pid)},
    {icon:"folder", label:p.folder ? "Папка: " + p.folder : "Перемістити в папку…", act:() => textDialog("Папка проєкту", folders.length ? "Наявні папки: " + folders.map(esc).join(", ") + ". Залиште порожнім, щоб прибрати з папки." : "Введіть назву папки. Залиште порожнім, щоб прибрати з папки.", p.folder, "Зберегти", v => updateProject(pid, {folder:v.trim()}))},
    {icon:"hash", label:"Теги…", act:() => textDialog("Теги", "Через кому, напр.: склад, закупівлі, 2026", (p.tags || []).join(", "), "Зберегти", v => updateProject(pid, {tags:v.split(",").map(t => t.trim()).filter(Boolean).slice(0, 8)}))},
    {sep:true},
    {icon:"open", label:"Відкрити", act:() => go(pid)},
    {icon:"edit", label:"Перейменувати", act:() => renameDialog(pid)},
    ...(WIKI ? [] : [{icon:"copy", label:"Дублювати", act:() => duplicateProject(pid)}]), // у WikiRazom копія була б без простору
    {sep:true},
    {icon:"trash", label:"Видалити", danger:true, act:() => deleteDialog(pid)}
  ]);
}

/* ---- templates ---- */
/* Логістичні шаблони: ланцюжок кроків зверху вниз; рішення — «так» далі по ланцюжку, «ні» — бічний крок (to: індекс кроку, куди він веде, або "end");
   q — відкрите питання поруч із кроком. Кожен крок має роль (who) і дані процесу (система, документ, SLA) */
const LOGI_ROLES = [["Менеджер", "blue"], ["Комірник", "green"], ["Водій", "amber"], ["1С", "violet"]];
const LOGI = {
  rc_receive:[["terminal", "Машина прибула на РЦ", "Водій"], ["process", "Зареєструвати прибуття, призначити ворота", "Менеджер", {system:"WMS", sla:"15 хв"}, "Хто погоджує приймання без супровідних документів?"], ["process", "Вивантажити й перерахувати товар", "Комірник", {doc:"Прибуткова накладна", sla:"2 год"}],
    ["decision", "Кількість збігається з накладною?", "Комірник", null, null, ["process", "Скласти акт розбіжностей", "Менеджер", {system:"1С", doc:"Акт розбіжностей"}, 4]], ["process", "Оприбуткувати товар", "1С", {system:"1С", doc:"Прихідна накладна"}], ["process", "Розмістити на зберігання", "Комірник", {system:"WMS", sla:"4 год"}], ["terminal", "Товар доступний до відвантаження"]],
  rc_ship:[["terminal", "Замовлення магазину", "Менеджер"], ["process", "Сформувати завдання на комплектацію", "1С", {system:"1С", doc:"Замовлення магазину"}], ["process", "Зібрати товар за листом підбору", "Комірник", {system:"WMS", doc:"Лист підбору", sla:"3 год"}, "Що робимо, якщо магазин не приймає частину товару?"],
    ["decision", "Усе зібрано?", "Комірник", null, null, ["process", "Погодити заміну або недовкладення", "Менеджер", {sla:"30 хв"}, 4]], ["process", "Завантажити машину, оформити ТТН", "Водій", {system:"1С", doc:"ТТН"}], ["process", "Доставити в магазин", "Водій", {sla:"до 10:00"}], ["terminal", "Магазин прийняв товар"]],
  rc_move:[["terminal", "Потреба в переміщенні", "Менеджер"], ["process", "Створити документ переміщення", "1С", {system:"1С", doc:"Переміщення товарів"}], ["process", "Відібрати й упакувати товар", "Комірник", {system:"WMS", sla:"4 год"}], ["process", "Перевезти на РЦ-отримувач", "Водій", {doc:"ТТН", sla:"1 доба"}, "Хто відповідає за товар у дорозі між РЦ?"],
    ["decision", "Отримано без розбіжностей?", "Комірник", null, null, ["process", "Скласти акт розбіжностей", "Менеджер", {system:"1С", doc:"Акт розбіжностей"}, 5]], ["process", "Провести надходження", "1С", {system:"1С", doc:"Переміщення товарів"}], ["terminal", "Переміщення завершено"]],
  store_return:[["terminal", "Магазин ініціює повернення", "Менеджер"], ["process", "Оформити заявку на повернення", "Менеджер", {system:"1С", doc:"Заявка на повернення"}], ["process", "Забрати товар з магазину", "Водій", {doc:"ТТН", sla:"2 дні"}], ["process", "Перевірити стан товару", "Комірник", {sla:"1 доба"}, "Чи потрібне погодження категорійного менеджера для списання?"],
    ["decision", "Товар придатний до продажу?", "Комірник", null, null, ["process", "Списати або повернути постачальнику", "Менеджер", {system:"1С", doc:"Акт списання"}, "end"]], ["process", "Повернути на склад", "1С", {system:"1С", doc:"Повернення від покупця"}], ["terminal", "Повернення закрито"]],
  inventory:[["terminal", "План інвентаризації", "Менеджер"], ["process", "Заблокувати рухи по зоні", "1С", {system:"WMS"}], ["process", "Перерахувати комірки", "Комірник", {system:"WMS", doc:"Лист перерахунку", sla:"8 год"}, "Хто затверджує списання нестачі понад норму?"],
    ["decision", "Розбіжностей немає?", "Менеджер", null, null, ["process", "Повторний перерахунок і пояснення", "Комірник", {sla:"2 год"}, 4]], ["process", "Провести інвентаризаційний опис", "1С", {system:"1С", doc:"Інвентаризаційний опис"}], ["process", "Розблокувати зону", "Менеджер", {system:"WMS"}], ["terminal", "Інвентаризацію завершено"]]
};
function tplData(kind){
  const N = {}, E = {}; let i = 0, roles = null;
  const n = (type, text, x, y, extra) => { const id = "t" + (++i); const s = SHAPES[type]; N[id] = {type, text, x, y, w:s.w, h:s.h, ...(extra || {})}; return id; };
  const e = (a, b, label, extra) => { E["te" + (++i)] = makeEdge(a, b, {label:label || "", ...(extra || {})}); };
  if(kind === "process"){
    const a = n("terminal","Початок",210,40), b = n("process","Крок 1",200,160), c = n("process","Крок 2",200,300), d = n("terminal","Кінець",210,440);
    e(a,b); e(b,c); e(c,d);
  } else if(kind === "decision"){
    const a = n("terminal","Початок",330,40), b = n("process","Отримати запит",320,150), c = n("decision","Все гаразд?",325,290);
    const d = n("process","Виконати",100,480), f = n("process","Уточнити деталі",540,480), g = n("terminal","Кінець",110,620);
    e(a,b); e(b,c); e(c,d,"так",{fromSide:"left",toSide:"top"}); e(c,f,"ні",{fromSide:"right",toSide:"top"}); e(d,g); e(f,b,"повторити",{style:"dashed",fromSide:"right",toSide:"right"});
  } else if(kind === "lanes"){
    // ролі доріжок — і в ролях проєкту: працюють кольори ролей, легенда й фільтр «За роллю»
    roles = [["Менеджер", "blue"], ["Система", "violet"], ["Склад", "green"]];
    n("zone","Менеджер",40,40,{w:980,h:220,color:"blue"}); n("zone","Система",40,290,{w:980,h:220,color:"violet"}); n("zone","Склад",40,540,{w:980,h:220,color:"green"});
    const a = n("terminal","Запит",120,120,{who:"Менеджер"}), b = n("process","Перевірити залишок",420,360,{who:"Система"}), c = n("decision","Є на складі?",430,580,{who:"Склад"}), d = n("process","Відвантажити",760,600,{h:84, who:"Склад"});
    e(a,b,"",{fromSide:"right",toSide:"top"}); e(b,c); e(c,d,"так");
  } else if(LOGI[kind]){
    roles = LOGI_ROLES; const cx = 420, ids = [], side = []; let y = 40;
    for(const [type, text, who, fields, q, no] of LOGI[kind]){
      const s = SHAPES[type], id = n(type, text, cx - s.w/2, y, {...(who ? {who} : {}), ...(fields ? {fields:{...fields}} : {})}); ids.push(id);
      if(q){ const qid = n("question", q, cx + 200, y + s.h/2 - SHAPES.question.h/2); e(qid, id, "", {style:"dotted", arrow:"none"}); }
      if(no){ const [t2, x2, w2, f2, to] = no, s2 = SHAPES[t2]; side.push([id, n(t2, x2, cx - s.w/2 - 80 - s2.w, y + s.h/2 - s2.h/2, {who:w2, ...(f2 ? {fields:{...f2}} : {})}), to]); }
      y += s.h + 64;
    }
    ids.forEach((id, j) => { if(j) e(ids[j - 1], id, N[ids[j - 1]].type === "decision" ? "так" : ""); });
    const end = ids[ids.length - 1];
    for(const [dec, sid, to] of side){ e(dec, sid, "ні", {fromSide:"left", toSide:"right"}); e(sid, to === "end" ? end : ids[to], "", {fromSide:"bottom", toSide:"left"}); }
  }
  return {nodes:N, edges:E, ...(roles ? {roles} : {})};
}
/* cat — розділ у діалозі «Новий проєкт»; власні шаблони команди показуються першими */
const TEMPLATES = [
  {id:"blank", cat:"Базові", name:"Порожнє полотно", desc:"Почати з нуля"},
  {id:"process", cat:"Базові", name:"Простий процес", desc:"Початок, кроки, кінець"},
  {id:"decision", cat:"Базові", name:"Процес із рішенням", desc:"Розгалуження так / ні"},
  {id:"lanes", cat:"Базові", name:"Доріжки за ролями", desc:"Хто що робить"},
  {id:"rc_receive", cat:"Логістика", name:"Приймання товару на РЦ", desc:"Ворота, перерахунок, розбіжності"},
  {id:"rc_ship", cat:"Логістика", name:"Комплектація і відвантаження в магазин", desc:"Підбір, ТТН, доставка"},
  {id:"rc_move", cat:"Логістика", name:"Переміщення між РЦ", desc:"Документ, перевезення, надходження"},
  {id:"store_return", cat:"Логістика", name:"Повернення з магазину", desc:"Заявка, перевірка, списання"},
  {id:"inventory", cat:"Логістика", name:"Інвентаризація", desc:"Блокування, перерахунок, опис"}
];
function thumbFromData(d){ return Object.values(d.nodes).map(n => [n.x, n.y, n.w, n.h, n.type, n.color || ""]); }
function newProjectDialog(opts){
  opts = opts || {};
  let tpl = opts.tpl || "blank";
  openModal(`<div class="dlg wide" role="dialog" aria-label="Новий проєкт">
    <div class="dlg-h"><h2>${esc(opts.title || "Новий проєкт")}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b">
      <label class="lbl" for="npName">Назва</label>
      <input class="fld" id="npName" value="${esc(opts.name || "")}" placeholder="Наприклад: Приймання товару на складі" maxlength="120">
      ${opts.hideTpl ? "" : (() => { const all = (S.templates || []).filter(t => t.kind === "project").map(t => ({id:"u:" + t.id, cat:"Шаблони команди", name:t.name, desc:"Власний шаблон", data:t})).concat(TEMPLATES);
        return [...new Set(all.map(t => t.cat))].map((c, ci) => `<h3 class="lbl" id="npC${ci}">${esc(c)}</h3><div class="tpls" role="group" aria-labelledby="npC${ci}">${all.filter(t => t.cat === c).map(t => `<button class="tpl" data-tpl="${esc(t.id)}" aria-pressed="${t.id === tpl}"><div class="thumb">${thumbSVG({thumb:t.id === "blank" ? [] : thumbFromData(t.data ? mainSheetOnly({nodes:t.data.nodes || {}, edges:t.data.edges || {}}) : tplData(t.id))})}</div><span>${esc(t.name)}<small>${esc(t.desc)}</small></span></button>`).join("")}</div>`).join(""); })()}
    </div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="npGo">${esc(opts.cta || "Створити")}</button></div></div>`, m => {
    const inp = $("#npName", m); inp.focus(); inp.select();
    $$("[data-tpl]", m).forEach(b => b.addEventListener("click", () => { tpl = b.dataset.tpl; $$("[data-tpl]", m).forEach(x => x.setAttribute("aria-pressed", String(x === b))); }));
    const go_ = () => { const name = inp.value.trim() || "Новий проєкт"; closeModal(); createProject(name, tpl, opts).then(pid => { if(opts.onCreated) opts.onCreated(pid); go(pid); }); };
    $("#npGo", m).addEventListener("click", go_);
    inp.addEventListener("keydown", e => { if(e.key === "Enter") go_(); });
  });
}
async function createProject(name, tpl, opts){
  const pid = uid("p"); const ut = tpl && tpl.startsWith("u:") && (S.templates || []).find(x => x.id === tpl.slice(2)); // власний шаблон з аркушами й ролями (поле sheets) переносить їх у новий проєкт; старий шаблон без sheets — лише основний аркуш
  const multi = ut && Array.isArray(ut.sheets), td = ut && {nodes:clone(ut.nodes || {}), edges:clone(ut.edges || {})};
  const d = ut ? (multi ? td : mainSheetOnly(td)) : tplData(tpl); const t = Date.now();
  const meta = {name, createdAt:t, updatedAt:t, nodeCount:Object.keys(d.nodes).length, thumb:thumbFromData(multi ? mainSheetOnly(d) : d), rolesM:{}, desc:""};
  if(multi){
    const sh = ut.sheets.filter(s => s && typeof s.id === "string" && SEG_RE.test(s.id));
    if(sh.length) meta.sheetsM = Object.fromEntries(sh.map((s, i) => [s.id, {name:String(s.name || "Аркуш " + (i + 2)).slice(0, 40), ord:i}]));
    if(ut.rolesM && typeof ut.rolesM === "object" && !Array.isArray(ut.rolesM)) meta.rolesM = Object.fromEntries(Object.entries(ut.rolesM).filter(([id, r]) => SEG_RE.test(id) && r && typeof r.name === "string").map(([id, r]) => [id, {name:r.name, color:COLORS.includes(r.color) ? r.color : "grey", ord:+r.ord || 0}]));
    for(const k of ["mainName", "numbering", "legend"]) if(ut[k]) meta[k] = ut[k];
  }
  if(!ut && d.roles) meta.rolesM = Object.fromEntries(d.roles.map(([name, color], i) => ["r" + (i + 1), {name, color, ord:i}]));
  if(opts && opts.parent){ meta.parent = opts.parent; }
  S.projects.set(pid, meta);
  writeBatch([{op:"set", col:"projects", id:pid, data:meta}, ...Object.entries(d.nodes).map(([id, n]) => ({op:"set", col:`projects/${pid}/nodes`, id, data:n})), ...Object.entries(d.edges).map(([id, e]) => ({op:"set", col:`projects/${pid}/edges`, id, data:e}))], "pnew/" + pid);
  return pid;
}
function renameDialog(pid){
  const p = S.projects.get(pid);
  openModal(`<div class="dlg" role="dialog" aria-label="Перейменувати"><div class="dlg-h"><h2>Перейменувати проєкт</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><input class="fld" id="rnName" value="${esc(p.name)}" maxlength="120"></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="rnGo">Зберегти</button></div></div>`, m => {
    const inp = $("#rnName", m); inp.focus(); inp.select();
    const ok = () => { const v = inp.value.trim(); if(v) updateProject(pid, {name:v}); closeModal(); };
    $("#rnGo", m).addEventListener("click", ok); inp.addEventListener("keydown", e => { if(e.key === "Enter") ok(); });
  });
}
function updateProject(pid, patch){
  const p = S.projects.get(pid); if(!p) return;
  S.projects.set(pid, mergePatch(p, patch));
  enqueueOp({op:"update", col:"projects", id:pid, data:patch}, "projects/" + pid);
  if(!$("#home").hidden) renderHome(); else if(pid === S.pid){ ensureSheetValid(); renderCrumbs(); renderSheets(); }
}
async function duplicateProject(pid){
  const p = S.projects.get(pid); if(!p) return;
  toast("Копіюю проєкт…");
  try{
    const [ns, es] = await Promise.all([col(`projects/${pid}/nodes`).get(), col(`projects/${pid}/edges`).get()]);
    const np = uid("p"); const t = Date.now();
    const meta = {...clone(p), name:(p.name || "Проєкт") + " (копія)", createdAt:t, updatedAt:t}; delete meta.parent;
    S.projects.set(np, meta);
    writeBatch([{op:"set", col:"projects", id:np, data:meta}, ...ns.docs.map(d => ({op:"set", col:`projects/${np}/nodes`, id:d.id, data:clone(d.data())})), ...es.docs.map(d => ({op:"set", col:`projects/${np}/edges`, id:d.id, data:clone(d.data())}))], "pnew/" + np);
    renderHome(); toast("Створено «" + meta.name + "»");
  }catch(e){ toast("Не вдалося скопіювати проєкт"); }
}
async function purgeProject(pid){
  dropQueued(pid); // запізнілі записи цього проєкту з черги не воскресять його документи
  /* сервер сам видаляє всі дані проєкту разом із ним */
  if(!SELF){
    try{ const res = await Promise.all(PROJECT_COLS.map(c => col(`projects/${pid}/${c}`).get().then(sn => [c, sn])));
      writeBatch(res.flatMap(([c, sn]) => sn.docs.map(d => ({op:"delete", col:`projects/${pid}/${c}`, id:d.id})))); }
    // не вдалося прочитати вміст: сам проєкт лишаємо (він повернеться в кошик), щоб видалення можна було повторити
    catch(e){ PURGED.delete(pid); toast("Не вдалося повністю видалити проєкт — спробуйте ще раз"); return; }
  }
  enqueueOp({op:"delete", col:"projects", id:pid});
}
function deleteDialog(pid){
  const p = S.projects.get(pid);
  openModal(`<div class="dlg" role="dialog" aria-label="Видалити проєкт"><div class="dlg-h"><h2>Видалити «${esc(p.name)}»?</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">${p.deletedAt ? "Проєкт, усі його блоки та версії буде видалено для всіх учасників назавжди. Скасувати це не можна." : "Проєкт переміститься в кошик. Там його можна відновити протягом 30 днів."}</p></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn danger solid" id="dlGo">${ic("trash","sm")}${p.deletedAt ? "Видалити назавжди" : "Перемістити в кошик"}</button></div></div>`, m => {
    $(".dlg-f [data-close]", m).focus(); // небезпечна дія: фокус — на «Скасувати»
    $("#dlGo", m).addEventListener("click", async () => {
      if(!p.deletedAt){ closeModal(); updateProject(pid, {deletedAt:Date.now()}); if(S.pid === pid) go(null); else renderHome(); toast("Проєкт у кошику. Його можна відновити протягом 30 днів"); return; }
      closeModal();
      S.projects.delete(pid); purgeProject(pid);
      if(S.pid === pid) go(null); else renderHome();
      toast("Проєкт видалено");
    });
  });
}

/* ===================== inspector ===================== */
const insp = $("#insp"); let inspSig = "", inspK = "";
/* предмет панелі: вибраний документ (і те, що з ним показано), для кількох блоків і огляду проєкту — версія схеми.
   Не змінився предмет — панель не перебудовується (віддалені зміни інших блоків, панорамування) */
function inspKey(){
  const p = proj(), base = [oid(p), S.ro ? 1 : 0, oid(S.preview), S.snapOn ? 1 : 0, S.showAllQ ? 1 : 0, S.showAllT ? 1 : 0, S.showAllC ? 1 : 0].join(",");
  if(S.selEdge){ const e = S.edges.get(S.selEdge); return base + "|e" + oid(e) + "," + oid(e && S.nodes.get(e.from)) + "," + oid(e && S.nodes.get(e.to)); }
  if(S.sel.size === 1){ const n = S.nodes.get([...S.sel][0]); return base + "|n" + oid(n) + "," + oid(n && n.link && S.projects.get(n.link)) + "," + (n && n.link ? JSON.stringify(linkTarget(n)) : "") + "," + inLinkLabel(n ? [...S.sel][0] : ""); }
  // кілька блоків: лише те, що показано (кількість, однаковість кольору / ролі / статусу, групи, блокування)
  if(S.sel.size > 1){ const ns = [...S.sel].map(id => S.nodes.get(id)).filter(Boolean); if(!ns.length) return base + "|m0";
    const c0 = colorOf(ns[0]), w0 = ns[0].who || "", s0 = ns[0].status || ""; let sc = 1, sw = 1, ss = 1, g = 0, l = 1;
    let xs = ""; for(const n of ns){ if(colorOf(n) !== c0) sc = 0; if((n.who || "") !== w0) sw = 0; if((n.status || "") !== s0) ss = 0; if(n.group) g = 1; if(!n.locked) l = 0; xs += "\u0002" + n.type + (n.icon || "") + (n.fs || "") + (n.fields ? JSON.stringify(n.fields) : ""); }
    return base + "|m" + [ns.length, sc && c0, sw && w0, ss && s0, g, l, xs].join("\u0001"); }
  // огляд проєкту: кількості, статуси, відкриті питання, задачі й обговорення — без перебудови, якщо змінилося інше (координати, текст звичайних блоків)
  let sg = base + "|p" + S.nodes.size + "," + S.edges.size;
  for(const [id, n] of S.nodes){ if(n.status) sg += "\u0001" + n.status; if(n.type === "question" || n.task) sg += "\u0002" + id + n.type + (n.status || "") + (n.task ? JSON.stringify(n.task) : "") + n.text; }
  if(S.ccount) for(const [id, c] of S.ccount){ const n = S.nodes.get(id); sg += "\u0003" + id + c + (n ? firstLine(n.text) : ""); }
  return sg;
}
/* зразки кольору — radiogroup із «блукаючим» tabindex (стрілки — між зразками, Enter / пробіл — вибрати) */
function swatches(cur, attr, lid){ const has = COLORS.includes(cur); return `<div class="sws" role="radiogroup"${lid ? ` aria-labelledby="${lid}"` : ""}>${COLORS.map((c, i) => `<button class="sw" role="radio" ${attr}="${c}" aria-checked="${c === cur}" tabindex="${c === cur || (!has && !i) ? 0 : -1}" aria-label="${COLOR_NAMES[c]}" data-tip="${COLOR_NAMES[c]}" style="background:var(--k-${safeCol(c)}-f);border-color:var(--k-${safeCol(c)}-s)"></button>`).join("")}</div>`; }
function seg(name, opts, cur, lid){ return `<div class="seg" data-seg="${name}" role="group"${lid ? ` aria-labelledby="${lid}"` : ""}>${opts.map(([v, l, t]) => `<button data-v="${v}" aria-pressed="${v === cur}" ${t ? `data-tip="${t}" aria-label="${t}"` : ""}>${l}</button>`).join("")}</div>`; }
const lblH = (id, t) => `<h3 class="lbl" id="${id}">${t}</h3>`;
function roleOptions(cur){ const p = proj(); const rs = rolesOf(p).map(r => r.name); if(cur && !rs.includes(cur)) rs.push(cur); return `<option value="">—</option>` + rs.map(r => `<option${r === cur ? " selected" : ""}>${esc(r)}</option>`).join(""); }
/* «Нова роль» — окрема кнопка поруч зі списком, а не пункт списку (стрілка вниз у списку не відкриває діалог) */
const newRoleBtn = dis => S.ro ? "" : `<button class="ib" id="iNewRole" type="button" aria-label="Нова роль" data-tip="Нова роль"${dis}>${ic("plus", "sm")}</button>`;
/* список у панелі: вибір мишею чи у спливному списку — одразу; стрілками по закритому списку — лише гортання, запис один раз на Enter або при виході з поля */
function selectField(el, apply){
  if(!el) return; let orig = el.value, kb = false, pend = false;
  const fire = () => { pend = false; if(el.value !== orig){ orig = el.value; apply(el.value); } };
  el.addEventListener("focus", () => { orig = el.value; pend = false; });
  el.addEventListener("pointerdown", () => { kb = false; });
  el.addEventListener("keydown", e => { if(e.key === "Enter"){ if(pend){ e.preventDefault(); fire(); } return; } if(!e.altKey && !e.ctrlKey && !e.metaKey && /^(Arrow|Home$|End$|Page)|^.$/.test(e.key)){ kb = true; setTimeout(() => { kb = false; }); } });
  el.addEventListener("change", () => { if(kb){ kb = false; pend = true; return; } fire(); });
  // після переходу фокуса (не під час blur): панель тоді не перебудовується з-під поля, на яке перейшли
  el.addEventListener("blur", () => { if(pend) setTimeout(() => { if(pend) fire(); }); });
}
function statusOptions(cur, mixed){ return Object.entries(STATUS).map(([k,v]) => `<option value="${k}"${!mixed && k === (cur||"") ? " selected" : ""}>${v}</option>`).join(""); }
/* довгі списки огляду проєкту: перші 20 і кнопка «Показати всі» */
const LIST_CAP = 20;
const capList = (a, flag) => S[flag] ? a : a.slice(0, LIST_CAP);
const moreBtn = (a, flag) => !S[flag] && a.length > LIST_CAP ? `<button class="btn ghost" data-showall="${flag}" style="align-self:flex-start">Показати всі (${a.length})</button>` : "";
function renderInspector(force){
  if(!S.pid) return;
  insp.hidden = !S.inspOpen;
  if(!S.inspOpen) return;
  const sig = S.selEdge ? "e:" + S.selEdge : S.sel.size === 1 ? "n:" + [...S.sel][0] : S.sel.size > 1 ? "m:" + [...S.sel].sort().join(",") : "p";
  const key = inspKey();
  if(!force && sig === inspSig && (key === inspK || insp.contains(document.activeElement))) return;
  // той самий предмет (зміна з клавіатури, віддалена правка): фокус і прокрутка панелі лишаються на місці
  const same = sig === inspSig, fk = same ? focusKey(insp) : null, st = insp.scrollTop;
  inspSig = sig; inspK = key;
  const dis = S.ro ? " disabled" : "";
  const head = (icon, title) => `<div class="insp-h"><h2>${icon ? ic(icon) : ""}<span>${esc(title)}</span></h2><button class="ib" id="iClose" aria-label="Сховати панель" data-tip="Сховати панель">${ic("x")}</button></div>`;
  let h = "";
  if(S.selEdge){
    const e = S.edges.get(S.selEdge); if(!e){ S.selEdge = null; return renderInspector(true); }
    const a = S.nodes.get(e.from), b = S.nodes.get(e.to);
    h = head("link", "Зв'язок") + `
      <div class="sec"><p class="hint"><b>${esc(firstLine(a && a.text).slice(0,40))}</b> → <b>${esc(firstLine(b && b.text).slice(0,40))}</b></p>
        <label class="lbl" for="iLbl">Підпис</label><input class="fld" id="iLbl" value="${esc(e.label || "")}" placeholder="напр. так / ні"${dis}></div>
      <div class="sec">${lblH("ihRoute", "Маршрут")}${seg("route", [["elbow","Кутовий"],["curve","Плавний"],["straight","Прямий"]], e.route || "elbow", "ihRoute")}
        ${lblH("ihStyle", "Лінія")}${seg("style", [["solid","Суцільна"],["dashed","Пунктир"],["dotted","Точки"]], e.style || "solid", "ihStyle")}
        ${lblH("ihArrow", "Стрілки")}${seg("arrow", [["end","→","На кінці"],["both","↔","З обох боків"],["none","—","Без стрілок"]], e.arrow || (e.style === "dotted" ? "none" : "end"), "ihArrow")}</div>
      <div class="sec">${lblH("ihColor", "Колір")}${swatches(e.color || "default", "data-ecolor", "ihColor")}</div>
      <div class="sec"><div class="two"><div><label class="lbl" for="iFs">Виходить</label><select class="fld" id="iFs"${dis}>${["auto","top","right","bottom","left"].map(s => `<option value="${s}"${(e.fromSide||"auto") === s ? " selected" : ""}>${{auto:"Авто",top:"Зверху",right:"Справа",bottom:"Знизу",left:"Зліва"}[s]}</option>`).join("")}</select></div>
        <div><label class="lbl" for="iTs">Входить</label><select class="fld" id="iTs"${dis}>${["auto","top","right","bottom","left"].map(s => `<option value="${s}"${(e.toSide||"auto") === s ? " selected" : ""}>${{auto:"Авто",top:"Зверху",right:"Справа",bottom:"Знизу",left:"Зліва"}[s]}</option>`).join("")}</select></div></div>
        <p class="hint">Кружок на кінці стрілки можна перетягнути на іншу точку блока (їх 12) або на інший блок. Білий «+» на лінії додає вигин, який можна тягнути; подвійний клік по вигину видаляє його.</p></div>
      <div class="sec edit-only"><div class="acts"><button class="btn" id="iRev">⇄ Розвернути</button>${e.wp || e.mx != null || e.my != null || e.fp != null || e.tp != null ? `<button class="btn" id="iWpReset">Скинути вигини</button>` : ""}<button class="btn danger" id="iDel">${ic("trash","sm")}Видалити</button></div></div>`;
  } else if(S.sel.size === 1){
    const id = [...S.sel][0], n = S.nodes.get(id); if(!n) return;
    const lt = linkTarget(n), lp = lt && lt.kind === "proj" && lt.ok && S.projects.get(n.link), ls = lt && lt.kind !== "proj" ? lt : null, src = inLinks().get(id) || [];
    h = head("s_" + n.type, SHAPES[n.type]?.label || "Блок") + `
      <div class="sec">${lblH("ihShape", "Фігура")}<div class="shapes" role="group" aria-labelledby="ihShape">${SHAPE_KEYS.map(k => `<button class="shp" data-type="${k}" aria-pressed="${k === n.type}" aria-label="${SHAPES[k].label}" data-tip="${SHAPES[k].label}"${dis}>${ic("s_" + k)}</button>`).join("")}</div></div>
      <div class="sec"><label class="lbl" for="iText">Текст</label>${S.ro ? "" : `<div class="rt-bar" role="toolbar" aria-label="Форматування"><button data-rt="b" data-tip="${macKeys("Жирний · Ctrl+B")}"><b>B</b></button><button data-rt="i" data-tip="${macKeys("Курсив · Ctrl+I")}"><i>I</i></button><button data-rt="ul" data-tip="Список">•</button><button data-rt="a" data-tip="${macKeys("Посилання · Ctrl+K")}">${ic("link","sm")}</button></div>`}<textarea class="fld" id="iText" rows="3"${dis}>${esc(n.text)}</textarea>${linksRowHTML(n.text)}</div>
      <div class="sec">${lblH("ihColor", "Колір")}${swatches(colorOf(n), "data-color", "ihColor")}</div>
      <div class="sec">${lblH("ihIcon", "Іконка")}<div class="icons" role="group" aria-labelledby="ihIcon"><button class="shp" data-icon="" aria-pressed="${!n.icon}" data-tip="Без іконки"${dis}>${ic("x","sm")}</button>${Object.entries(ICONS).map(([k, l]) => `<button class="shp" data-icon="${k}" aria-pressed="${n.icon === k}" data-tip="${l}" aria-label="${l}"${dis}>${ic(k)}</button>`).join("")}</div></div>
      <div class="sec"><div class="rows"><div><label class="lbl" for="iWho">Відповідальний</label><div class="sel-row"><select class="fld" id="iWho"${dis}>${roleOptions(n.who)}</select>${newRoleBtn(dis)}</div></div>
        <div><label class="lbl" for="iStatus">Статус</label><select class="fld" id="iStatus"${dis}>${statusOptions(n.status)}</select></div></div></div>
      ${fieldsHTML(n, dis)}
      <div class="sec" id="fSec"><h3 class="lbl" id="ihFiles">Вкладення <span class="cnt" id="fCount"></span></h3><div class="flist" id="fList"></div>${S.ro ? "" : `<div class="acts"><button class="btn" id="fAdd">${ic("upload","sm")}Додати файл…</button></div><p class="hint">Фото, скріншоти 1С, PDF. Можна вставити зображення з буфера (Ctrl+V) або перетягнути файл на блок.</p>`}</div>
      <div class="sec"><label class="lbl" for="iDet">Опис і деталі</label><textarea class="fld" id="iDet" rows="5" maxlength="80000" placeholder="Подробиці: формули, домовленості, посилання, хто і коли…"${dis}>${esc(n.details || "")}</textarea></div>
      <div class="sec" id="cSec"><h3 class="lbl" id="ihCom">Коментарі <span class="badge" id="cCount" hidden></span></h3><div class="clist" id="cList"></div>
        ${S.ro ? "" : COARSE_MQ.matches ? `<div class="cin-row"><textarea class="fld" id="cIn" rows="2" placeholder="Напишіть коментар…"></textarea><button class="ib cin-send" id="cSend" aria-label="Надіслати">${ic("send")}</button></div>`
          : `<textarea class="fld" id="cIn" rows="2" placeholder="Напишіть коментар… ${macKeys("Ctrl+Enter")} — надіслати"></textarea><div class="acts"><button class="btn primary" id="cSend">${ic("send","sm")}Надіслати</button></div>`}</div>
      <div class="sec">${lblH("ihSub", "Підсхема та переходи")}${lp ? `<div class="linkbox">${ic("folder")}<span class="nm">${esc(lp.name)}</span><button class="btn primary" id="iOpenLink">${ic("open","sm")}Відкрити</button></div><div class="acts edit-only"><button class="btn ghost" id="iUnlink">Відв'язати</button></div>`
        : ls ? `<div class="linkbox">${ic(ls.kind === "sheet" ? "template" : "link")}<span class="nm">${ls.ok ? (ls.kind === "sheet" ? "Аркуш «" : "Блок «") + esc(ls.label) + "»" : "Перехід видалено"}</span>${ls.ok ? `<button class="btn primary" id="iOpenLink">${ic("open","sm")}Перейти</button>` : ""}</div><div class="acts edit-only"><button class="btn ghost" id="iPickSheet" aria-haspopup="menu">Змінити…</button><button class="btn ghost" id="iUnlink">Відв'язати</button></div>`
        : `<p class="hint">${WIKI ? "Продовжте процес на іншому аркуші або прив'яжіть існуючу схему." : "Розгорніть цей крок в окрему детальну схему або продовжте процес на іншому аркуші."} На блоці з'явиться кнопка переходу.</p><div class="acts edit-only">${WIKI ? "" : `<button class="btn" id="iMkLink">${ic("plus","sm")}Створити підсхему</button>`}<button class="btn ghost" id="iPickLink" aria-haspopup="menu">${ic("link","sm")}Прив'язати існуючу</button><button class="btn ghost" id="iPickSheet" aria-haspopup="menu">${ic("template","sm")}Перехід на аркуш…</button></div>`}
        ${src.length ? `<p class="hint">Сюди веде: ${src.slice(0, 5).map(s => `<button class="tag" data-from="${esc(s)}" style="border:0;cursor:pointer">«${esc(cut(firstLine((S.allNodes.get(s) || {}).text) || "блок", 30))}»</button>`).join(" ")}</p>` : ""}</div>
      <div class="sec"><div class="two"><div><label class="lbl" for="iW">Ширина</label><input class="fld" id="iW" type="number" min="40" step="8" value="${Math.round(n.w)}"${dis}></div><div><label class="lbl" for="iH">Висота</label><input class="fld" id="iH" type="number" min="28" step="8" value="${Math.round(n.h)}"${dis}></div></div>
        <div class="two"><div><label class="lbl" for="iFsz">Розмір тексту</label><select class="fld" id="iFsz"${dis}>${[12,13,14,15,16,18,20,24,28].map(s => `<option${(n.fs || (n.type === "text" ? 20 : 15)) === s ? " selected" : ""}>${s}</option>`).join("")}</select></div><div></div></div></div>
      <div class="sec edit-only"><div class="acts"><button class="btn" id="iDup">${ic("copy","sm")}Дублювати</button><button class="btn ghost" id="iLock" data-tip="${n.locked ? 'Розблокувати' : 'Заблокувати: не рухати й не видаляти'}">${ic(n.locked ? "unlock" : "lock","sm")}${n.locked ? "Розблокувати" : "Заблокувати"}</button>${n.group ? `<button class="btn ghost" id="iUngroup">Розгрупувати</button>` : ""}<button class="btn ghost" id="iFront" data-tip="На передній план">${ic("front","sm")}</button><button class="btn ghost" id="iBack" data-tip="На задній план">${ic("backz","sm")}</button><button class="btn danger" id="iDel">${ic("trash","sm")}Видалити</button></div></div>`;
  } else if(S.sel.size > 1){
    const ns = [...S.sel].map(id => S.nodes.get(id)).filter(Boolean); if(!ns.length) return;
    const same = f => ns.every(n => (n[f] || "") === (ns[0][f] || "")) ? (ns[0][f] || "") : null;
    const sv = f => { const v0 = f(ns[0]); return ns.every(n => f(n) === v0) ? v0 : null; }, ty = sv(n => n.type), icn = sv(n => n.icon || ""), fsz = sv(n => n.fs || (n.type === "text" ? 20 : 15));
    // дані процесу: однакове значення — у полі, різні — порожнє поле з підказкою «Різні»
    const FK = ["system", "doc", "sla", "cost"], cf = {}, mixed = new Set(); for(const k of FK){ const v = sv(n => n.fields && n.fields[k] != null ? String(n.fields[k]) : ""); if(v === null) mixed.add(k); else if(v !== "") cf[k] = k === "cost" ? +v : v; }
    h = head(null, plural(ns.length, "блок вибрано", "блоки вибрано", "блоків вибрано")) + `
      <div class="sec edit-only">${lblH("ihAlign", "Вирівнювання")}<div class="aligns" role="group" aria-labelledby="ihAlign">${[["l","alignL","За лівим краєм"],["c","alignC","По центру"],["r","alignR","За правим краєм"],["t","alignT","За верхом"],["m","alignM","По середині"],["b","alignB","За низом"],["dh","distH","Рівномірно по горизонталі"],["dv","distV","Рівномірно по вертикалі"]].map(([m,i,t]) => `<button class="ib" data-align="${m}" data-tip="${t}" aria-label="${t}">${ic(i)}</button>`).join("")}</div></div>
      <div class="sec">${lblH("ihColor", "Колір")}${swatches(ns.every(n => colorOf(n) === colorOf(ns[0])) ? colorOf(ns[0]) : "", "data-color", "ihColor")}</div>
      <div class="sec"><div class="rows"><div><label class="lbl" for="iWho">Відповідальний</label><div class="sel-row"><select class="fld" id="iWho"${dis}>${same("who") === null ? `<option value="__mixed" selected>Різні</option>` : ""}${roleOptions(same("who") || "")}</select>${newRoleBtn(dis)}</div></div>
        <div><label class="lbl" for="iStatus">Статус</label><select class="fld" id="iStatus"${dis}>${same("status") === null ? `<option value="__mixed" selected>Різні</option>` : ""}${statusOptions(same("status") || "", same("status") === null)}</select></div></div></div>
      <div class="sec">${lblH("ihShape", "Фігура")}<div class="shapes" role="group" aria-labelledby="ihShape">${SHAPE_KEYS.map(k => `<button class="shp" data-type="${k}" aria-pressed="${k === ty}" aria-label="${SHAPES[k].label}" data-tip="${SHAPES[k].label}"${dis}>${ic("s_" + k)}</button>`).join("")}</div></div>
      <div class="sec">${lblH("ihIcon", "Іконка")}<div class="icons" role="group" aria-labelledby="ihIcon"><button class="shp" data-icon="" aria-pressed="${icn === ""}" data-tip="Без іконки" aria-label="Без іконки"${dis}>${ic("x","sm")}</button>${Object.entries(ICONS).map(([k, l]) => `<button class="shp" data-icon="${k}" aria-pressed="${icn === k}" data-tip="${l}" aria-label="${l}"${dis}>${ic(k)}</button>`).join("")}</div>
        <div class="two"><div><label class="lbl" for="iFsz">Розмір тексту</label><select class="fld" id="iFsz"${dis}>${fsz === null ? `<option value="" selected>Різні</option>` : ""}${[12,13,14,15,16,18,20,24,28].map(s => `<option${fsz === s ? " selected" : ""}>${s}</option>`).join("")}</select></div><div></div></div></div>
      ${fieldsHTML({fields:cf}, dis, mixed)}
      <div class="sec edit-only"><div class="acts"><button class="btn" id="iTaskAll">${ic("task","sm")}Задача для всіх</button><button class="btn ghost" id="iSimilar" aria-haspopup="menu">${ic("pointer","sm")}Виділити схожі</button></div></div>
      <div class="sec edit-only"><div class="acts"><button class="btn" id="iGroup">${ic("layout","sm")}Згрупувати</button>${ns.some(n => n.group) ? `<button class="btn" id="iUngroup">Розгрупувати</button>` : ""}<button class="btn" id="iLock">${ic(ns.every(n => n.locked) ? "unlock" : "lock","sm")}${ns.every(n => n.locked) ? "Розблокувати" : "Заблокувати"}</button></div></div>
      <div class="sec edit-only"><div class="acts"><button class="btn" id="iDup">${ic("copy","sm")}Дублювати</button><button class="btn" id="iFitSel">${ic("fit","sm")}Показати</button><button class="btn danger" id="iDel">${ic("trash","sm")}Видалити</button></div></div>`;
  } else {
    const p = proj() || {};
    const qs = [...S.nodes.entries()].filter(([,n]) => n.type === "question" && n.status !== "done" && n.status !== "rejected");
    const counts = {}; for(const n of S.nodes.values()) if(n.status) counts[n.status] = (counts[n.status] || 0) + 1;
    h = head("folder", "Проєкт") + `
      <div class="sec"><label class="lbl" for="iPDesc">Опис проєкту</label><textarea class="fld" id="iPDesc" rows="3" placeholder="Про що ця схема, для кого, які рішення вже є…"${dis}>${esc(p.desc || "")}</textarea></div>
      <div class="sec"><div class="stats"><div class="stat"><b>${S.nodes.size}</b><span>блоків</span></div><div class="stat"><b>${S.edges.size}</b><span>зв'язків</span></div><div class="stat"><b>${qs.length}</b><span>питань</span></div></div>
        ${Object.keys(counts).length ? `<p class="hint">${Object.entries(counts).map(([k,v]) => `${STATUS[k]}: ${v}`).join(" · ")}</p>` : ""}</div>
      <div class="sec">${lblH("ihRoles", "Ролі та відповідальні")}
        ${rolesOf(p).map((r, i) => `<div class="role"><button class="sw" data-rcol="${esc(r.id)}" style="background:var(--k-${safeCol(r.color)}-f);border-color:var(--k-${safeCol(r.color)}-s)" aria-label="Змінити колір ролі" data-tip="Змінити колір"${dis}></button><input class="fld" data-rname="${esc(r.id)}" value="${esc(r.name)}"${dis}><button class="ib edit-only" data-rdel="${esc(r.id)}" aria-label="Видалити роль">${ic("x","sm")}</button></div>`).join("") || `<p class="hint">Додайте ролі (Менеджер, Склад, 1С…), щоб позначати на блоках, хто за що відповідає.</p>`}
        <div class="acts edit-only"><button class="btn ghost" id="iAddRole">${ic("plus","sm")}Додати роль</button></div></div>
      <div class="sec">${lblH("ihDisc", "Обговорення")}<div class="clist" id="cOverview"></div></div>
      <div class="sec">${lblH("ihQ", "Відкриті питання")}${qs.length ? `<div class="qlist">${capList(qs, "showAllQ").map(([id,n]) => `<button class="qitem" data-goto="${id}"><b>?</b><span>${esc(firstLine(n.text).slice(0, 110))}</span></button>`).join("")}${moreBtn(qs, "showAllQ")}</div>` : `<p class="hint">Немає. Додайте фігуру «Відкрите питання» (клавіша 6), щоб фіксувати те, що треба вирішити.</p>`}</div>
      <div class="sec">${lblH("ihLook", "Вигляд схеми")}${seg("pstyle", [["classic","Класика"],["contrast","Контраст"],["pastel","Пастель"]], p.style || "classic", "ihLook")}
        <label class="hint" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="iNum" ${p.numbering ? "checked" : ""}${dis}> Нумерація кроків (1, 2, 3…)</label>
        <label class="hint" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="iLeg" ${p.legend ? "checked" : ""}${dis}> Легенда ролей на полотні (потрапляє в PNG)</label></div>
      <div class="sec">${lblH("ihTasks", "Задачі")}${(() => { const ts = [...S.nodes].filter(([,n]) => n.task).sort((a,b) => (a[1].task.done - b[1].task.done) || String(a[1].task.due || "9").localeCompare(String(b[1].task.due || "9"))); return ts.length ? `<div class="qlist">${capList(ts, "showAllT").map(([id,n]) => `<button class="qitem" data-goto="${id}"><b>${n.task.done ? "✓" : "□"}</b><span>${esc(firstLine(n.text).slice(0, 80))}<br><small class="hint">${esc(n.task.who || "без виконавця")}${n.task.due ? " · до " + esc(n.task.due.split("-").reverse().join(".")) : ""}</small></span></button>`).join("")}${moreBtn(ts, "showAllT")}</div>` : `<p class="hint">Зробіть питання задачею: виділіть його → «⋯» на панелі → «Зробити задачею».</p>`; })()}</div>
      <div class="sec">${lblH("ihCanvas", "Полотно")}<label class="hint" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="iSnap" ${S.snapOn ? "checked" : ""}> Прив'язка до сітки та напрямних</label>
        <p class="hint">Підказка: двічі клікніть по полотну, щоб додати крок. Виділіть блок і натисніть «+» біля нього, щоб продовжити схему. Правий клік відкриває меню.</p></div>`;
  }
  insp.innerHTML = h;
  if(S.sel.size === 1 && !S.selEdge){
    $$(".sec", insp).forEach(sec => { sec.dataset.tab = sec.querySelector("#iText,#iWho") ? "text" : sec.querySelector(".shapes,[data-color],#iW,.icons") ? "look" : "details"; });
    const at = S.itab || "text"; insp.dataset.at = at;
    const bar = document.createElement("div"); bar.className = "itabs"; bar.innerHTML = [["text","Текст"],["look","Вигляд"],["details","Деталі"]].map(([k,l]) => `<button data-it="${k}" aria-pressed="${k === at}">${l}</button>`).join("");
    insp.querySelector(".insp-h").after(bar);
    $$("[data-it]", bar).forEach(b => b.addEventListener("click", () => { S.itab = b.dataset.it; insp.dataset.at = S.itab; $$("[data-it]", bar).forEach(x => x.setAttribute("aria-pressed", String(x === b))); }));
  } else delete insp.dataset.at;
  bindInspector();
  if(same){ insp.scrollTop = st; restoreFocus(insp, fk); }
}
/* стрілки в групі зразків: фокус переходить по колу, вибір — Enter / пробіл */
insp.addEventListener("keydown", ev => {
  const r = ev.target.closest && ev.target.closest('[role="radio"]'), g = r && r.closest('[role="radiogroup"]'); if(!g || !/^Arrow/.test(ev.key)) return;
  ev.preventDefault(); ev.stopPropagation();
  const rs = $$('[role="radio"]', g), i = rs.indexOf(r), t = rs[(i + (ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1) + rs.length) % rs.length];
  rs.forEach(x => x.tabIndex = x === t ? 0 : -1); t.focus();
});
function liveField(el, k, id, field, transform){
  if(S.preview){ el.disabled = true; return; }
  if(!el) return; let orig = null;
  el.addEventListener("focus", () => { const c = getK(k, id); orig = c ? c[field] : null; });
  el.addEventListener("input", () => { const c = getK(k, id); if(!c) return; (k === "n" ? S.nodes : S.edges).set(id, {...c, [field]:transform ? transform(el.value) : el.value}); bumpVer(); render(); });
  el.addEventListener("blur", ev => {
    const c = getK(k, id); if(!c) return; const v = transform ? transform(el.value) : el.value;
    // запис перебудовує панель посеред переходу фокуса (Tab на наступне поле): фокус — на новий елемент із тим самим ключем, а не на body
    if(orig !== null && v !== orig){ const fk = focusKey(insp, ev.relatedTarget); (k === "n" ? S.nodes : S.edges).set(id, {...c, [field]:orig}); commit([{k, id, data:{...c, [field]:v}}]); if(fk) setTimeout(() => { if(focusLost()) restoreFocus(insp, fk); }); }
    orig = null;
  });
}
function askRole(cb){
  openModal(`<div class="dlg" role="dialog" aria-label="Нова роль"><div class="dlg-h"><h2>Нова роль</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><input class="fld" id="nrName" placeholder="Наприклад: Склад" maxlength="40"></div><div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="nrGo">Додати</button></div></div>`, m => {
    const inp = $("#nrName", m); inp.focus();
    const ok = () => { const v = inp.value.trim(); closeModal(); if(!v) return; ensureRoles([v]);
      cb && cb(v); };
    $("#nrGo", m).addEventListener("click", ok); inp.addEventListener("keydown", e => { if(e.key === "Enter") ok(); });
  });
}
function bindInspector(){
  const on = (sel, ev, fn) => { const el = $(sel, insp); if(el) el.addEventListener(ev, fn); };
  on("#iClose", "click", () => toggleInsp(false));
  if(S.selEdge){
    const id = S.selEdge;
    liveField($("#iLbl", insp), "e", id, "label");
    $$("[data-seg]", insp).forEach(sg => sg.addEventListener("click", ev => { const b = ev.target.closest("[data-v]"); if(!b || S.ro) return; commit([{k:"e", id, data:{...S.edges.get(id), [sg.dataset.seg]:b.dataset.v}}]); renderInspector(true); }));
    $$("[data-ecolor]", insp).forEach(b => b.addEventListener("click", () => { if(S.ro) return; commit([{k:"e", id, data:{...S.edges.get(id), color:b.dataset.ecolor === "default" ? "" : b.dataset.ecolor}}]); renderInspector(true); }));
    on("#iFs", "change", e => commit([{k:"e", id, data:{...S.edges.get(id), fromSide:e.target.value}}]));
    on("#iTs", "change", e => commit([{k:"e", id, data:{...S.edges.get(id), toSide:e.target.value}}]));
    on("#iWpReset", "click", resetBends);
    on("#iRev", "click", () => { const c = S.edges.get(id); { const d = {...c, from:c.to, to:c.from, fromSide:c.toSide || "auto", toSide:c.fromSide || "auto"}; delete d.fp; delete d.tp; if(c.fp != null) d.tp = c.fp; if(c.tp != null) d.fp = c.tp; if(Array.isArray(c.wp)) d.wp = c.wp.slice().reverse(); commit([{k:"e", id, data:d}]); } renderInspector(true); });
    on("#iDel", "click", ev => { deleteSel(); if(!ev.detail) focusCanvas(); });
    return;
  }
  if(S.sel.size === 1){
    const id = [...S.sel][0];
    liveField($("#iText", insp), "n", id, "text");
    liveField($("#iDet", insp), "n", id, "details");
    $$("[data-type]", insp).forEach(b => b.addEventListener("click", () => changeType(id, b.dataset.type)));
    liveComments(id); bindRichBar(insp); bindFields(id); bindFiles(id);
    $$("[data-color]", insp).forEach(b => b.addEventListener("click", () => { if(S.ro) return; commit([{k:"n", id, data:{...S.nodes.get(id), color:b.dataset.color}}]); renderInspector(true); }));
    selectField($("#iWho", insp), v => commit([{k:"n", id, data:{...S.nodes.get(id), who:v}}]));
    on("#iNewRole", "click", () => askRole(name => { const c = S.nodes.get(id); if(c) commit([{k:"n", id, data:{...c, who:name}}]); renderInspector(true); }));
    selectField($("#iStatus", insp), v => commit([{k:"n", id, data:{...S.nodes.get(id), status:v}}]));
    on("#iW", "change", e => { const n0 = S.nodes.get(id), m = {...n0, w:Math.max(minNodeW(n0), +e.target.value || 0)}; if(m.type !== "zone") m.h = Math.max(m.h, fitH(m)); e.target.value = Math.round(m.w); commit([{k:"n", id, data:m}]); });
    on("#iH", "change", e => { const n0 = S.nodes.get(id), h = Math.max(n0.type === "zone" ? 40 : fitH(n0), +e.target.value || 0); e.target.value = Math.round(h); commit([{k:"n", id, data:{...n0, h}}]); });
    on("#iFsz", "change", e => commit([{k:"n", id, data:{...S.nodes.get(id), fs:+e.target.value}}]));
    $$("[data-icon]", insp).forEach(b => b.addEventListener("click", () => { if(S.ro) return; const d = {...S.nodes.get(id)}; if(b.dataset.icon) d.icon = b.dataset.icon; else delete d.icon; commit([{k:"n", id, data:d}]); renderInspector(true); }));
    on("#iLock", "click", toggleLockSel); on("#iUngroup", "click", ungroupSel);
    if(S.nodes.get(id).locked) $$("#iText,#iDet,#iWho,#iNewRole,#iStatus,#iW,#iH,#iFsz,[data-type],[data-color],[data-icon],#iDel", insp).forEach(el => { el.disabled = true; });
    on("#iDup", "click", duplicateSel); on("#iDel", "click", ev => { deleteSel(); if(!ev.detail) focusCanvas(); });
    on("#iFront", "click", () => zorder(1)); on("#iBack", "click", () => zorder(-1));
    on("#iOpenLink", "click", () => followLink(S.nodes.get(id)));
    on("#iPickSheet", "click", ev => pickSheetLink(ev.currentTarget, id));
    $$("[data-from]", insp).forEach(b => b.addEventListener("click", () => gotoNode(b.dataset.from)));
    on("#iUnlink", "click", () => { const d = {...S.nodes.get(id)}; delete d.link; commit([{k:"n", id, data:d}]); renderInspector(true); });
    on("#iMkLink", "click", () => {
      const n = S.nodes.get(id);
      newProjectDialog({title:"Нова підсхема", name:firstLine(n.text).slice(0, 80) || "Підсхема", tpl:"process", cta:"Створити й відкрити", parent:S.pid,
        onCreated:pid => { const cur = S.nodes.get(id); if(cur){ commit([{k:"n", id, data:{...cur, link:pid}}]); flushMeta(); } }});
    });
    on("#iPickLink", "click", ev => {
      const items = [...S.projects.entries()].filter(([pid]) => pid !== S.pid).sort((a,b) => (b[1].updatedAt||0) - (a[1].updatedAt||0)).slice(0, 14)
        .map(([pid, p]) => ({icon:"folder", label:p.name, act:() => commit([{k:"n", id, data:{...S.nodes.get(id), link:pid}}])}));
      showMenu(ev.currentTarget, items.length ? [{mh:"Прив'язати до проєкту"}, ...items] : [{mh:"Інших проєктів ще немає"}]);
    });
    return;
  }
  if(S.sel.size > 1){
    $$("[data-align]", insp).forEach(b => b.addEventListener("click", () => align(b.dataset.align)));
    $$("[data-color]", insp).forEach(b => b.addEventListener("click", () => { if(S.ro) return; patchSel({color:b.dataset.color}); renderInspector(true); }));
    const mids = [...S.sel]; // запис зі списку може статися вже після зміни виділення (вихід із поля кліком по іншому блоку)
    selectField($("#iWho", insp), v => { if(v !== "__mixed") patchSel({who:v}, mids); });
    on("#iNewRole", "click", () => askRole(name => { patchSel({who:name}, mids); renderInspector(true); }));
    selectField($("#iStatus", insp), v => { if(v !== "__mixed") patchSel({status:v}, mids); });
    $$("[data-type]", insp).forEach(b => b.addEventListener("click", () => changeTypeSel(b.dataset.type, mids)));
    $$("[data-icon]", insp).forEach(b => b.addEventListener("click", () => { if(!S.ro) patchSel({icon:b.dataset.icon || undefined}, mids); }));
    on("#iFsz", "change", e => { if(e.target.value) patchSel({fs:+e.target.value}, mids); });
    $$("[data-fld]", insp).forEach(el => el.addEventListener("change", () => { if(!S.ro) patchSel({fields:{[el.dataset.fld]:fieldVal(el.dataset.fld, el.value)}}, mids); }));
    on("#iTaskAll", "click", () => taskDialog(mids));
    on("#iSimilar", "click", ev => similarMenu(ev.currentTarget));
    on("#iGroup", "click", groupSel); on("#iUngroup", "click", ungroupSel); on("#iLock", "click", toggleLockSel);
    on("#iDup", "click", duplicateSel); on("#iDel", "click", ev => { deleteSel(); if(!ev.detail) focusCanvas(); }); on("#iFitSel", "click", () => fit(false, S.sel));
    return;
  }
  const pd = $("#iPDesc", insp);
  if(pd) pd.addEventListener("change", () => updateProject(S.pid, {desc:pd.value}));
  $$("[data-rname]", insp).forEach(inp => inp.addEventListener("change", () => {
    const p = proj(); const roles = rolesOf(p); const r0 = roles.find(r => r.id === inp.dataset.rname); if(!r0) return; const old = r0.name; const v = inp.value.trim(); if(!v) { renderInspector(true); return; }
    r0.name = v; saveRoles(roles);
    const ops = [...S.allNodes].filter(([,n]) => n.who === old).map(([nid,n]) => ({k:"n", id:nid, data:{...n, who:v}})); if(ops.length) commit(ops, false, {force:true, keepSheet:true});
  }));
  $$("[data-rcol]", insp).forEach(b => b.addEventListener("click", () => { const p = proj(); const roles = rolesOf(p); const r0 = roles.find(r => r.id === b.dataset.rcol); if(!r0) return; const pal = COLORS.slice(1, 8); r0.color = pal[(pal.indexOf(r0.color) + 1) % pal.length]; saveRoles(roles); render(); renderInspector(true); }));
  $$("[data-rdel]", insp).forEach(b => b.addEventListener("click", () => { const p = proj(); saveRoles(rolesOf(p).filter(r => r.id !== b.dataset.rdel)); render(); renderInspector(true); }));
  on("#iAddRole", "click", () => askRole(() => renderInspector(true)));
  $$("[data-showall]", insp).forEach(b => b.addEventListener("click", () => { S[b.dataset.showall] = true; renderInspector(true); }));
  $$("[data-goto]", insp).forEach(b => b.addEventListener("click", () => { selectOnly([b.dataset.goto]); centerOn(b.dataset.goto); }));
  on("#iSnap", "change", e => { S.snapOn = e.target.checked; });
  on("#iNum", "change", e => { updateProject(S.pid, {numbering:e.target.checked}); render(); });
  on("#iLeg", "change", e => { updateProject(S.pid, {legend:e.target.checked}); render(); });
  $$('[data-seg="pstyle"] [data-v]', insp).forEach(b => b.addEventListener("click", () => { if(S.ro) return; updateProject(S.pid, {style:b.dataset.v}); render(); renderInspector(true); }));
  renderCommentOverview();
}
function toggleInsp(v){ S.inspOpen = v == null ? !S.inspOpen : v; if(!S.inspOpen){ S.inspPinned = false; insp.style.height = ""; } $("#eInsp").setAttribute("aria-pressed", String(S.inspOpen)); renderInspector(true); render(); }
/* телефон: панель — нижній аркуш над доком. Тягнути за шапку — змінити висоту (30–85%), різко вниз більш ніж на 80 px — закрити */
const PHONE_MQ = matchMedia("(max-width:860px)");
insp.addEventListener("pointerdown", ev => {
  const h = ev.target.closest(".insp-h"); if(!PHONE_MQ.matches || !h || ev.target.closest("button,input,select,textarea")) return;
  const stage = $(".ed-body").getBoundingClientRect(), y0 = ev.clientY, h0 = insp.getBoundingClientRect().height; let dy = 0;
  try{ h.setPointerCapture(ev.pointerId); }catch(e){ /* вказівник уже відпущено */ }
  const move = e => { dy = e.clientY - y0; insp.style.height = clamp(h0 - dy, stage.height * .3, stage.height * .85) + "px"; insp.style.maxHeight = "none"; };
  const up = () => { h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up); insp.style.maxHeight = ""; if(dy > 80 && h0 - dy < stage.height * .3 + 1){ insp.style.height = ""; toggleInsp(false); } };
  h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
});

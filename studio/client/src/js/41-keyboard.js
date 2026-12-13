/* ===================== keyboard ===================== */
/* Реєстр дій: палітра команд (Ctrl+K) і довідка клавіш (openHelp) будуються з нього.
   {id, label, kw — слова для пошуку, key — клавіші для показу ([Ctrl]+[K]), grp — розділ довідки, icon, when — коли доступна, act; pal:false — лише в довідці} */
const selOne = () => S.sel.size === 1 && !S.selEdge ? [...S.sel][0] : null;
// новий крок — лише від блока потоку: від зони «+» не показується, і Tab / Ctrl+стрілка теж не створюють зону зі стрілкою
const selStep = () => { const id = selOne(), n = id && S.nodes.get(id); return n && n.type !== "zone" ? id : null; }, canEdit = () => !S.ro && !S.preview && !S.present;
const ACTIONS = [
  {id:"cmd", grp:"Основне", label:"Палітра команд", key:"[Ctrl]+[K]", pal:false},
  {id:"quick", grp:"Основне", label:"Швидко додати фігуру", key:"[/]", icon:"plus", kw:"фігура блок", when:canEdit, act:() => quickShape()},
  {id:"search", grp:"Основне", label:"Пошук по всіх аркушах", key:"[Ctrl]+[F]", icon:"search", kw:"знайти", act:openSearch},
  {id:"undo", grp:"Основне", label:"Скасувати", key:"[Ctrl]+[Z]", icon:"undo", when:canEdit, act:undo},
  {id:"redo", grp:"Основне", label:"Повторити", key:"[Ctrl]+[Shift]+[Z]", icon:"redo", when:canEdit, act:redo},
  {id:"help", grp:"Основне", label:"Гарячі клавіші та прийоми", key:"[?]", icon:"help", kw:"довідка допомога", act:openHelp},
  {id:"next", grp:"Кроки з клавіатури", label:"Наступний крок нижче", key:"[Tab]", icon:"plus", kw:"додати крок продовжити", when:() => canEdit() && selStep(), act:() => quickAdd(selStep(), "bottom")},
  {id:"nextR", grp:"Кроки з клавіатури", label:"Наступний крок праворуч", key:"[Shift]+[Tab]", icon:"plus", kw:"додати крок продовжити", when:() => canEdit() && selStep(), act:() => quickAdd(selStep(), "right")},
  {id:"nextDir", grp:"Кроки з клавіатури", label:"Новий крок у напрямку", key:"[Ctrl]+[←] [→] [↑] [↓]", pal:false},
  {id:"nav", grp:"Кроки з клавіатури", label:"До сусіднього блока", key:"[Alt]+[←] [→] [↑] [↓]", pal:false},
  {id:"edit", grp:"Кроки з клавіатури", label:"Редагувати текст", key:"[Enter]", icon:"edit", when:() => canEdit() && selOne(), act:() => startEdit(selOne())},
  {id:"comment", grp:"Кроки з клавіатури", label:"Коментар до блока", key:"[C]", icon:"comment", when:selOne, act:openComments},
  {id:"focus", grp:"Кроки з клавіатури", label:"Фокус: шлях від блока", key:"[F]", icon:"target", when:selOne, act:() => setFocus(selOne())},
  {id:"selall", grp:"Виділення", label:"Виділити все", key:"[Ctrl]+[A]", icon:"pointer", act:selectAll},
  {id:"similar", grp:"Виділення", label:"Виділити схожі за типом", key:"[Ctrl]+[Shift]+[A]", icon:"pointer", kw:"такі самі однакові", when:() => S.sel.size, act:() => selectSimilar("type")},
  {id:"dup", grp:"Виділення", label:"Дублювати", key:"[Ctrl]+[D]", icon:"copy", when:() => canEdit() && S.sel.size, act:duplicateSel},
  {id:"group", grp:"Виділення", label:"Згрупувати / розгрупувати", key:"[Ctrl]+[G] / [Ctrl]+[Shift]+[G]", icon:"layout", when:() => canEdit() && S.sel.size > 1, act:groupSel},
  {id:"del", grp:"Виділення", label:"Видалити виділене", key:"[Delete]", icon:"trash", when:() => canEdit() && (S.sel.size || S.selEdge), act:deleteSel},
  {id:"fit", grp:"Перегляд", label:"Показати все", key:"[Shift]+[1]", icon:"fit", act:() => fit(false)},
  {id:"z100", grp:"Перегляд", label:"Масштаб 100%", key:"[Shift]+[0]", icon:"search", kw:"зум", act:() => setZoom(1)},
  {id:"zsel", grp:"Перегляд", label:"До виділеного", key:"[Shift]+[2]", icon:"fit", when:() => S.sel.size, act:() => fit(false, S.sel)},
  {id:"zin", grp:"Перегляд", label:"Збільшити / зменшити", key:"[+] / [−]", icon:"plus", kw:"масштаб зум", act:() => zoomAt(1.2)},
  {id:"layTB", grp:"Перегляд", label:"Упорядкувати зверху вниз", key:"[Shift]+[L]", icon:"layout", kw:"вкладка розкласти автоматично", when:canEdit, act:() => autoLayout("TB")},
  {id:"layLR", grp:"Перегляд", label:"Упорядкувати зліва направо", icon:"layout", kw:"вкладка розкласти автоматично", when:canEdit, act:() => autoLayout("LR")},
  {id:"filters", grp:"Перегляд", label:"Фільтри та фокус…", icon:"filter", kw:"показати лише роль статус питання", act:() => filterMenu($("#dFilter"))},
  {id:"validate", grp:"Перегляд", label:"Перевірка схеми", icon:"i_check", kw:"помилки проблеми валідація", act:() => openValidate()},
  {id:"present", grp:"Перегляд", label:"Презентація", icon:"play", kw:"показ зустріч", act:() => startPresent()},
  {id:"snap", grp:"Перегляд", label:"Прив'язка до сітки: увімкнути / вимкнути", icon:"grid", kw:"сітка напрямні snap", act:() => { S.snapOn = !S.snapOn; toast(S.snapOn ? "Прив'язку до сітки увімкнено" : "Прив'язку до сітки вимкнено"); renderInspector(true); }},
  {id:"theme", grp:"Перегляд", label:"Темна / світла тема", icon:"moon", kw:"тема оформлення", act:() => applyTheme(currentTheme() === "dark" ? "light" : "dark", true)},
  {id:"num", grp:"Перегляд", label:"Нумерація кроків: увімкнути / вимкнути", icon:"hash", kw:"номери", when:() => !S.ro, act:() => { updateProject(S.pid, {numbering:!(proj() || {}).numbering}); render(); renderInspector(true); }},
  {id:"legend", grp:"Перегляд", label:"Легенда ролей: показати / сховати", icon:"user", kw:"ролі легенда", when:() => !S.ro, act:() => { updateProject(S.pid, {legend:!(proj() || {}).legend}); render(); renderInspector(true); }},
  {id:"version", grp:"Документи", label:"Зберегти версію…", icon:"history", kw:"версія знімок історія", act:() => { openVersions(); const i = $("#vName"); if(i) i.focus(); }},
  {id:"protocol", grp:"Документи", label:"Протокол зустрічі…", icon:"task", kw:"word pdf рішення", act:openProtocol},
  {id:"table", grp:"Документи", label:"Таблиця процесу", icon:"list", kw:"csv excel", act:openProcessTable},
  {id:"png", grp:"Документи", label:"Експорт у PNG", icon:"image", kw:"зображення картинка", act:exportPNG},
  {id:"pdf", grp:"Документи", label:"Експорт у PDF", icon:"pdf", kw:"друк", act:() => exportSchemePDF(false)},
  {id:"home", grp:"Документи", label:"Усі проєкти", icon:"folder", kw:"головна перейти проєкт", act:() => go(null)}
];
/* «Виділити схожі»: блоки поточного аркуша з тією самою роллю, статусом, типом або системою, що й виділені */
const SIMILAR = {who:["Роль", n => n.who || ""], status:["Статус", n => n.status || ""], type:["Тип", n => n.type], system:["Система", n => (n.fields && n.fields.system) || ""]};
function selectSimilar(k){
  const f = SIMILAR[k][1], vals = new Set([...S.sel].map(id => S.nodes.get(id)).filter(Boolean).map(f)); if(!vals.size) return;
  if(k !== "type" && [...vals].every(v => !v)){ toast("У виділених блоків не вказано: " + SIMILAR[k][0].toLowerCase()); return; }
  const ids = [...S.nodes].filter(([, n]) => n.type !== "zone" || k === "type").filter(([, n]) => vals.has(f(n)) && (k === "type" || f(n))).map(([id]) => id);
  selectOnly(ids); announce("Виділено " + plural(ids.length, "блок", "блоки", "блоків"));
}
function similarMenu(at){ showMenu(at, [{mh:"Виділити схожі"}, ...Object.entries(SIMILAR).map(([k, [l]]) => ({icon:"pointer", label:"За ознакою: " + l.toLowerCase(), key:k === "type" ? "Ctrl ⇧ A" : null, act:() => selectSimilar(k)}))]); }
/* Alt+стрілка: сусідній блок у цьому напрямку — спершу серед з'єднаних (вхідні й вихідні стрілки), інакше найближчий на полотні */
function neighbourIn(id, key){
  const a = P(id); if(!a) return null;
  const [dx, dy] = {ArrowRight:[1, 0], ArrowLeft:[-1, 0], ArrowDown:[0, 1], ArrowUp:[0, -1]}[key], ca = [a.x + a.w/2, a.y + a.h/2];
  const score = nid => { const b = P(nid); if(!b || nid === id || b.type === "zone") return Infinity; const vx = b.x + b.w/2 - ca[0], vy = b.y + b.h/2 - ca[1], along = vx*dx + vy*dy, side = Math.abs(vx*dy) + Math.abs(vy*dx); return along > 1 && side <= along * 2 ? along + side * 2 : Infinity; };
  const best = ids => { let r = null, s = Infinity; for(const nid of ids){ const v = score(nid); if(v < s){ s = v; r = nid; } } return r; };
  const linked = new Set(); for(const e of S.edges.values()){ if(e.from === id) linked.add(e.to); if(e.to === id) linked.add(e.from); }
  return best(linked) || best(S.nodes.keys());
}
function stepTo(key){
  const id = selOne(), t = id && neighbourIn(id, key); if(!t){ announce("У цьому напрямку блоків немає"); return; }
  selectOnly([t]); const n = P(t), r = svg.getBoundingClientRect(), [x1, y1] = toScreen(n.x, n.y), [x2, y2] = toScreen(n.x + n.w, n.y + n.h);
  if(x1 < 0 || y1 < 0 || x2 > r.width || y2 > r.height) centerOn(t);
  announce(firstLine(n.text) || SHAPES[n.type].label);
}
const ARROW_DIR = {ArrowRight:"right", ArrowLeft:"left", ArrowDown:"bottom", ArrowUp:"top"};
document.addEventListener("keydown", ev => {
  if(ev.target !== document && ev.target !== document.body && !document.contains(ev.target)) return;
  if(!modal.hidden){ if(ev.key === "Escape") closeModal(); return; }
  if(!menu.hidden){ if(ev.key === "Escape") closeMenu(true); return; } // поки відкрите меню, клавіші не діють на схему
  if(ev.key === "Escape" && tourOpen()){ endTour(); return; }
  if($("#editor").hidden) return;
  const ae = document.activeElement, tag = ae && ae.tagName;
  // галочка чи кнопка у фокусі — не введення тексту: гарячі клавіші мають працювати
  const typing = (/^(TEXTAREA|SELECT)$/.test(tag) || (tag === "INPUT" && !/^(checkbox|radio|button|submit|reset|range|color|file)$/i.test(ae.type || ""))) || (ae && ae.isContentEditable);
  const mod = ev.ctrlKey || ev.metaKey, key = ev.code && /^Key[A-Z]$/.test(ev.code) ? ev.code.slice(3).toLowerCase() : ev.key.toLowerCase();
  if(mod && key === "f"){ ev.preventDefault(); openSearch(); return; }
  if(typing) return;
  if(mod && key === "k"){ ev.preventDefault(); quickShape(null, true); return; }
  // кнопка, посилання, галочка у фокусі: Enter і пробіл — їхні (натиснути, перейти, поставити галочку), стрілки — повзунка й перемикача
  const ctl = ae && ae !== document.body && ae !== svg && !svg.contains(ae) && ae.matches && ae.matches("button,a[href],input,select,summary,[role=button],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=option]");
  if(ctl && (ev.key === "Enter" || ev.key === " " || (ev.key.startsWith("Arrow") && /^(range|radio)$/.test(ae.type || "")))) return;
  if(S.present && !mod && (ev.key === "ArrowRight" || ev.key === "ArrowDown" || ev.key === " " || ev.key === "PageDown")){ ev.preventDefault(); presentStep(1); return; }
  if(S.present && !mod && (ev.key === "ArrowLeft" || ev.key === "ArrowUp" || ev.key === "PageUp")){ ev.preventDefault(); presentStep(-1); return; }
  if(mod && key === "z"){ ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
  if(mod && key === "y"){ ev.preventDefault(); redo(); return; }
  if(mod && ev.shiftKey && key === "a"){ ev.preventDefault(); if(S.sel.size) selectSimilar("type"); return; }
  if(mod && key === "a"){ ev.preventDefault(); selectAll(); return; }
  if(mod && (key === "c" || key === "x")){ if(!S.sel.size) return; if(ev.code && ev.key.toLowerCase() !== key){ ev.preventDefault(); document.execCommand && document.execCommand(key === "c" ? "copy" : "cut"); } return; }
  if(mod && key === "v"){ return; }
  if(mod && key === "g"){ ev.preventDefault(); ev.shiftKey ? ungroupSel() : groupSel(); return; }
  if(mod && key === "d"){ ev.preventDefault(); duplicateSel(); return; }
  // Ctrl+стрілка: новий крок у цьому напрямку від єдиного виділеного блока
  if(mod && !ev.shiftKey && !ev.altKey && ARROW_DIR[ev.key] && selStep() && !S.present){ ev.preventDefault(); if(canEdit()) quickAdd(selStep(), ARROW_DIR[ev.key]); return; }
  if(mod) return;
  // Delete, цифри, стрілки на кнопці, до якої дійшли з клавіатури, не чіпають схему (WCAG 2.1.4); після клацання мишею по кнопці гарячі клавіші працюють, як і раніше
  if(ctl && ev.key !== "Escape" && !S.present && kbFocus(ae)) return;
  // Tab / Shift+Tab на полотні з одним виділеним блоком: наступний крок нижче / праворуч і одразу редагування тексту
  if(ev.key === "Tab" && selStep() && canEdit() && !ev.altKey && (!ae || ae === document.body || ae === svg || svg.contains(ae))){ ev.preventDefault(); quickAdd(selStep(), ev.shiftKey ? "right" : "bottom"); return; }
  if(ev.key === " "){ if(!S.space){ S.space = true; svg.classList.add("space"); } ev.preventDefault(); return; }
  if(ev.key === "Delete" || ev.key === "Backspace"){ ev.preventDefault(); deleteSel(); focusCanvas(); return; }
  if(ev.key === "Escape"){
    if(S.present){ stopPresent(); return; }
    if(S.preview){ stopPreview(); return; }
    if(S.focusSet || S.filter){ clearDim(); return; }
    if(S.diff){ S.diff = null; hideBanner("diff"); render(); return; }
    if(S.followPeer){ stopFollowPeer(); return; }
    if(S.followOffer){ S.dismissFollow = S.followOffer; S.followOffer = null; hideBanner("follow"); return; }
    selectOnly([]); return;
  }
  if(ev.key === "Enter"){ if(S.sel.size === 1){ ev.preventDefault(); startEdit([...S.sel][0]); } else if(S.selEdge){ ev.preventDefault(); startEdit(S.selEdge, "label"); } return; }
  if(S.present && (ev.key === "ArrowRight" || ev.key === "ArrowDown" || ev.key === " " || ev.key === "PageDown")){ ev.preventDefault(); presentStep(1); return; }
  if(S.present && (ev.key === "ArrowLeft" || ev.key === "ArrowUp" || ev.key === "PageUp")){ ev.preventDefault(); presentStep(-1); return; }
  if(ev.altKey && ARROW_DIR[ev.key] && selOne()){ ev.preventDefault(); stepTo(ev.key); return; }
  if(ev.key.startsWith("Arrow") && S.sel.size){ ev.preventDefault(); const s = ev.shiftKey ? 40 : 8; nudge(ev.key === "ArrowLeft" ? -s : ev.key === "ArrowRight" ? s : 0, ev.key === "ArrowUp" ? -s : ev.key === "ArrowDown" ? s : 0); return; }
  if(ev.shiftKey && (ev.code === "Digit1")){ fit(false); return; }
  if(ev.shiftKey && (ev.code === "Digit0")){ setZoom(1); return; }
  if(ev.shiftKey && (ev.code === "Digit2")){ if(S.sel.size) fit(false, S.sel); return; }
  if(/^[1-9]$/.test(ev.key) && !ev.shiftKey){ addNodeCenter(SHAPE_KEYS[+ev.key - 1]); return; }
  if(key === "v"){ setTool("select"); return; }
  if(key === "h"){ setTool("hand"); return; }
  if(ev.key === "+" || ev.key === "="){ zoomAt(1.2); return; }
  if(ev.key === "-" || ev.key === "_"){ zoomAt(1/1.2); return; }
  if(ev.key === "?"){ openHelp(); return; }
  if(ev.key === "/"){ ev.preventDefault(); quickShape(); return; }
  if(key === "f" && !ev.shiftKey){ if(S.focusSet || S.filter){ clearDim(); } else if(S.sel.size === 1) setFocus([...S.sel][0]); return; }
  if(ev.shiftKey && key === "l"){ autoLayout("TB"); return; }
  if(key === "c" && !ev.shiftKey && S.sel.size === 1){ openComments(); return; }
});
/* фокус прийшов із клавіатури, а не клацанням мишею по цьому самому елементу (Tab скидає «мишачий» елемент) */
document.addEventListener("pointerdown", ev => { const t = ev.target && ev.target.closest ? ev.target : null, l = t && t.closest("label"); ptrEl = l && l.control && !t.closest("button,a[href],input,select") ? l.control : t ? t.closest("button,a[href],input,select,summary,[role]") : null; }, true); // клік по підпису — «мишачим» стає його поле
document.addEventListener("keydown", ev => { if(ev.key === "Tab") ptrEl = null; }, true);
const kbFocus = el => el !== ptrEl;
/* після дії з клавіатури (видалення, кінець редагування) фокус, що «впав» на body, повертається на полотно, а не на початок сторінки */
const focusLost = () => { const a = document.activeElement; return !a || a === document.body || !a.isConnected || !a.getClientRects().length; };
function focusCanvas(){ requestAnimationFrame(() => setTimeout(() => { if(focusLost() && !$("#editor").hidden && modal.hidden && menu.hidden) try{ svg.focus({preventScroll:true}); }catch(e){ /* елемент уже не може отримати фокус */ } })); }
document.addEventListener("keyup", ev => { if(ev.key === " "){ S.space = false; svg.classList.remove("space"); } });
window.addEventListener("resize", () => render());
window.addEventListener("blur", () => { S.space = false; svg.classList.remove("space"); });

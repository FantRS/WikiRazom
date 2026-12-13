/* ===================== floating toolbar ===================== */
const ftb = $("#ftb"); let ftbHTML = "", ftbSize = null;
function ftbContent(){
  if(S.selEdge){
    const e = S.edges.get(S.selEdge); if(!e) return "";
    const ec = e.color || "default";
    return `<button class="fb" data-f="eroute" aria-haspopup="menu" data-tip="Маршрут">${ic("layout","sm")}<span class="t">${{elbow:"Кутовий", curve:"Плавний", straight:"Прямий"}[e.route || "elbow"]}</span></button>` +
      `<button class="fb" data-f="estyle" aria-haspopup="menu" data-tip="Лінія та стрілки"><span class="t">${{solid:"Суцільна", dashed:"Пунктир", dotted:"Точки"}[e.style || "solid"]}</span></button>` +
      `<button class="ib" data-f="ecolor" aria-haspopup="menu" data-tip="Колір"><span class="dot-sw" style="background:var(--k-${safeCol(ec)}-f);border-color:var(--k-${safeCol(ec)}-s)"></span></button>` +
      `<button class="ib" data-f="elabel" data-tip="Підпис">${ic("edit","sm")}</button><span class="vsep"></span><button class="ib" data-f="del" data-tip="Видалити">${ic("trash","sm")}</button>`;
  }
  const ns = [...S.sel].map(id => S.nodes.get(id)).filter(Boolean); if(!ns.length) return "";
  const one = ns.length === 1 ? ns[0] : null;
  // однаковість кольору, ролі й статусу — за один прохід
  const c0 = colorOf(ns[0]), w0 = ns[0].who || "", s0 = ns[0].status || ""; let sc = true, sw = true, ss = true;
  for(let i = 1; i < ns.length && (sc || sw || ss); i++){ const n = ns[i]; if(sc && colorOf(n) !== c0) sc = false; if(sw && (n.who || "") !== w0) sw = false; if(ss && (n.status || "") !== s0) ss = false; }
  const c = sc ? c0 : "default", who = sw ? w0 : null, st = ss ? s0 : null;
  const stc = st && STATUS_BADGE[st] ? STATUS_BADGE[st][0] : null;
  const cc = one ? (S.ccount && S.ccount.get([...S.sel][0])) || 0 : 0;
  return (one ? `<button class="ib" data-f="shape" aria-haspopup="menu" data-tip="Фігура">${ic("s_" + one.type)}</button>` : `<button class="ib" data-f="align" aria-haspopup="menu" data-tip="Вирівняти">${ic("alignL")}</button>`) +
    `<button class="ib" data-f="color" aria-haspopup="menu" data-tip="Колір"><span class="dot-sw" style="background:var(--k-${safeCol(c)}-f);border-color:var(--k-${safeCol(c)}-s)"></span></button>` +
    `<button class="fb" data-f="who" aria-haspopup="menu" data-tip="Відповідальний">${ic("user","sm")}<span class="t">${esc(who === null ? "Різні" : who || "Роль")}</span></button>` +
    `<button class="fb" data-f="status" aria-haspopup="menu" data-tip="Статус"><span class="stdot" style="${stc ? `background:var(--k-${safeCol(stc)}-s)` : "border:1.5px solid var(--faint)"}"></span><span class="t">${st === null ? "Різні" : st ? STATUS[st] : "Статус"}</span><span class="t-s" aria-hidden="true">${st === null ? "Різні" : st ? ({discuss:"Обговор.", agreed:"Погодж."}[st] || String(STATUS[st] || "").split(" ")[0]) : "Статус"}</span></button><span class="vsep"></span>` +
    (one ? `<button class="ib" data-f="comment" data-tip="Коментарі · C">${ic("comment","sm")}${cc ? `<span class="cnt">${cc}</span>` : ""}</button><button class="ib" data-f="edit" data-tip="Редагувати текст · Enter">${ic("edit","sm")}</button>` : `<button class="ib" data-f="layoutSel" aria-haspopup="menu" data-tip="Упорядкувати виділене">${ic("layout","sm")}</button>`) +
    (one ? `<button class="ib" data-f="more" aria-haspopup="menu" data-tip="Ще: фокус, реакції, задача, посилання">${ic("more","sm")}</button>` : `<button class="ib" data-f="frag" data-tip="Зберегти як фрагмент">${ic("bookmark","sm")}</button>`) + `<button class="ib" data-f="dup" data-tip="${macKeys("Дублювати · Ctrl D")}">${ic("copy","sm")}</button><button class="ib" data-f="del" data-tip="Видалити · Del">${ic("trash","sm")}</button>`;
}
function placeToolbar(){
  const D = S.drag;
  if(S.ro || !S.pid || S.editing || (D && D.moved && D.kind !== "none") || S.anim || (!S.sel.size && !S.selEdge)){ ftb.hidden = true; return; }
  const html = ftbContent(); if(!html){ ftb.hidden = true; return; }
  if(html !== ftbHTML || ftb.hidden){ if(html !== ftbHTML){ const fk = focusKey(ftb); ftb.innerHTML = html; restoreFocus(ftb, fk); } ftbHTML = html; ftb.hidden = false; }
  let bx, top1, bot1;
  if(S.selEdge){ const g = edgeGeom(S.edges.get(S.selEdge)); if(!g){ ftb.hidden = true; return; } const [sx, sy] = toScreen(g.mid[0], g.mid[1]); bx = sx; top1 = sy - 22; bot1 = sy + 22; }
  else { const b = bbox(S.sel); if(!b){ ftb.hidden = true; return; } const [x1, y1] = toScreen(b.x, b.y), [x2, y2] = toScreen(b.x + b.w, b.y + b.h); bx = (x1 + x2)/2; top1 = y1 - 40; bot1 = y2 + 40; }
  // розміри полотна — з кешу (VS), панелі — від ResizeObserver (після розкладки, до малювання): читати їх тут означало б
  // примусово перераховувати розкладку всієї сторінки після кожної зміни виділення
  const vs = viewSize(), W = vs.w, H = vs.h, fh = (ftbSize && ftbSize.h) || 42, fw = (ftbSize && ftbSize.w) || 320;
  // зліва — не під панеллю фігур; над виділенням заважає інший блок, вкладки аркушів чи банер — ставимо під виділенням
  const L = innerWidth > 860 && !S.ro ? FTB_OBS.pal : 0, left = clamp(bx, L + fw/2 + 8, Math.max(L + fw/2 + 8, W - fw/2 - 8));
  let top = top1 - fh; if(top < 8 || ftbBlocked(left - fw/2, top, fw, fh)) top = bot1; top = clamp(top, 8, Math.max(8, H - fh - (innerWidth <= 860 ? 130 : 72)));
  ftb.style.left = left + "px"; ftb.style.top = top + "px";
}
/* перешкоди для панелі дій: розміри панелі фігур і верхніх смуг — з ResizeObserver, а не читанням розкладки щокадру */
const FTB_OBS = {pal:0};
if(typeof ResizeObserver !== "undefined") new ResizeObserver(() => { const p = $("#pal"); FTB_OBS.pal = p.hidden || !p.offsetWidth ? 0 : p.offsetLeft + p.offsetWidth; }).observe($("#pal"));
function ftbBlocked(x, y, w, h){
  const hit = el => el && !el.hidden && el.offsetHeight && !(x + w < el.offsetLeft || x > el.offsetLeft + el.offsetWidth || y + h < el.offsetTop || y > el.offsetTop + el.offsetHeight);
  if(hit($("#sheets")) || hit($("#banner"))) return true;
  if(S.nodes.size > 1500) return false; // великі схеми: без перебору блоків щокадру
  const [wx1, wy1] = [(x - S.view.x)/S.view.k, (y - S.view.y)/S.view.k], wx2 = wx1 + w/S.view.k, wy2 = wy1 + h/S.view.k;
  for(const [id, n] of S.nodes){ if(n.type === "zone" || S.sel.has(id)) continue; if(!(n.x + n.w < wx1 || n.x > wx2 || n.y + n.h < wy1 || n.y > wy2)) return true; }
  return false;
}
if(typeof ResizeObserver !== "undefined") new ResizeObserver(en => { const r = en[0].contentRect, b = en[0].borderBoxSize && en[0].borderBoxSize[0]; const w = b ? b.inlineSize : r.width, h = b ? b.blockSize : r.height; if(!w || !h) return; if(!ftbSize || ftbSize.w !== w || ftbSize.h !== h){ ftbSize = {w, h}; placeToolbar(); } }).observe(ftb);
else addEventListener("resize", () => { ftbSize = {w:ftb.offsetWidth, h:ftb.offsetHeight}; });
ftb.addEventListener("pointerdown", e => e.stopPropagation());
ftb.addEventListener("click", ev => {
  const b = ev.target.closest("[data-f]"); if(!b) return;
  const ids = [...S.sel], one = ids.length === 1 ? S.nodes.get(ids[0]) : null;
  const roles = rolesOf(proj());
  switch(b.dataset.f){
    case "shape": showMenu(b, SHAPE_KEYS.map((k, i) => ({icon:"s_" + k, label:SHAPES[k].label, key:String(i + 1), on:one && one.type === k, act:() => changeType(ids[0], k)}))); break;
    case "color": showMenu(b, COLORS.map(c => ({dot:c, label:COLOR_NAMES[c], on:one && colorOf(one) === c, act:() => patchSel({color:c})}))); break;
    case "who": showMenu(b, [{mh:"Відповідальний"}, {icon:"x", label:"Без ролі", act:() => patchSel({who:""})}, ...roles.map(r => ({dot:r.color, label:r.name, on:one && one.who === r.name, act:() => patchSel({who:r.name})})), {sep:true}, {icon:"plus", label:"Нова роль…", act:() => askRole(n => patchSel({who:n}))}]); break;
    case "status": showMenu(b, Object.entries(STATUS).map(([k, v]) => ({dot:STATUS_BADGE[k] ? STATUS_BADGE[k][0] : null, icon:k ? null : "x", label:v, on:one && (one.status || "") === k, act:() => patchSel({status:k})}))); break;
    case "align": showMenu(b, [["l","alignL","За лівим краєм"],["c","alignC","По центру"],["r","alignR","За правим краєм"],["t","alignT","За верхом"],["m","alignM","По середині"],["b","alignB","За низом"],["dh","distH","Рівномірно по горизонталі"],["dv","distV","Рівномірно по вертикалі"]].map(([m, i, t]) => ({icon:i, label:t, act:() => align(m)}))); break;
    case "layoutSel": layoutMenu(b); break;
    case "more": showMenu(b, [{icon:"target", label:"Фокус: шлях від блока", key:"F", act:() => setFocus(ids[0])}, {icon:"thumb", label:"Реакція…", act:() => reactMenu(b, ids[0])}, {icon:"task", label:one && one.task ? "Змінити задачу…" : "Зробити задачею…", act:() => taskDialog(ids[0])}, {icon:"link", label:"Копіювати посилання", act:() => copyLink(ids[0])}]); break;
    case "frag": saveFragment(); break;
    case "comment": openComments(); break;
    case "edit": startEdit(ids[0]); break;
    case "dup": duplicateSel(); break;
    case "del": deleteSel(); if(!ev.detail) focusCanvas(); break;
    case "eroute": { const e = S.edges.get(S.selEdge); showMenu(b, [["elbow","Кутовий"],["curve","Плавний"],["straight","Прямий"]].map(([v, l]) => ({label:l, on:(e.route || "elbow") === v, act:() => patchEdge({route:v})}))); break; }
    case "estyle": { const e = S.edges.get(S.selEdge); const ar = e.arrow || (e.style === "dotted" ? "none" : "end");
      showMenu(b, [{mh:"Лінія"}, ...[["solid","Суцільна"],["dashed","Пунктир"],["dotted","Точки"]].map(([v, l]) => ({label:l, on:(e.style || "solid") === v, act:() => patchEdge({style:v})})), {sep:true}, {mh:"Стрілки"}, ...[["end","→  На кінці"],["both","↔  З обох боків"],["none","—  Без стрілок"]].map(([v, l]) => ({label:l, on:ar === v, act:() => patchEdge({arrow:v})}))]); break; }
    case "ecolor": { const e = S.edges.get(S.selEdge); showMenu(b, COLORS.map(c => ({dot:c, label:COLOR_NAMES[c], on:(e.color || "default") === c, act:() => patchEdge({color:c === "default" ? "" : c})}))); break; }
    case "elabel": startEdit(S.selEdge, "label"); break;
  }
});

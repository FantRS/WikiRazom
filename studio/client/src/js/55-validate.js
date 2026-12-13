/* ===================== перевірка схеми ===================== */
/* Порт server/lib/diagram.js validate (ті самі коди й рівні) над відкритим аркушем: S.nodes, стрілки, ролі проєкту.
   Посилання блока на інший аркуш чи блок (link «sheet:…» / «node:…») — продовження процесу, а не тупик. TODO: спільний модуль із сервером */
const VFLOW = new Set(["process", "decision", "terminal", "io", "system", "question"]);
const linkCont = n => typeof (n && n.link) === "string" && /^(sheet|node):./.test(n.link);
function validateScheme(){
  const issues = [], add = (level, code, message, nodes, extra) => issues.push({level, code, message, nodes:nodes || [], ...(extra || {})});
  const nodes = [...S.nodes], out = new Map(), inn = new Map(), pairs = new Set();
  for(const [id] of nodes){ out.set(id, []); inn.set(id, []); }
  for(const [eid, e] of S.allEdges){
    const fa = S.nodes.has(e.from), ta = S.nodes.has(e.to); if(!fa && !ta) continue;
    if(!S.allNodes.has(e.from) || !S.allNodes.has(e.to)){ add("error", "edge_missing_node", "Стрілка посилається на відсутній блок", [e.from, e.to].filter(x => S.nodes.has(x))); continue; }
    if(fa !== ta) add("error", "edge_cross_sheet", "Стрілка з'єднує блоки різних аркушів", [e.from, e.to].filter(x => S.nodes.has(x)));
    if(e.from === e.to) add("warning", "self_loop", "Стрілка веде в той самий блок", [e.from]);
    const k = e.from + ">" + e.to; if(pairs.has(k)) add("warning", "duplicate_edge", "Дві стрілки між тими самими блоками", [e.from, e.to]); pairs.add(k);
    if(e.style === "dotted") continue;
    if(out.has(e.from)) out.get(e.from).push([eid, e]); if(inn.has(e.to)) inn.get(e.to).push([eid, e]);
  }
  const txt = id => `«${firstLine((S.nodes.get(id) || {}).text).slice(0, 50)}»`;
  const flow = nodes.filter(([, n]) => VFLOW.has(n.type) && n.type !== "question"), roles = rolesOf(proj()).map(r => r.name);
  for(const [id, n] of nodes){
    if(n.type !== "zone" && !String(n.text || "").trim()) add("warning", "empty_text", "Блок без тексту", [id]);
    if(n.type === "decision"){
      const o = out.get(id);
      if(o.length < 2) add("warning", "decision_branches", `Рішення ${txt(id)} має ${o.length} вихід(и): потрібно щонайменше 2`, [id]);
      else if(o.some(([, e]) => !e.label)) add("warning", "decision_unlabeled", `У рішення ${txt(id)} є стрілки без підпису (так/ні)`, [id]);
    }
    const cont = out.get(id).length || linkCont(n);
    if(VFLOW.has(n.type) && n.type !== "question" && !cont && !inn.get(id).length && flow.length > 1) add("warning", "isolated", `Блок ${txt(id)} ні з чим не з'єднаний`, [id]);
    else if(VFLOW.has(n.type) && !["terminal", "question"].includes(n.type) && inn.get(id).length && !cont) add("info", "dead_end", `Після ${txt(id)} процес обривається: додайте наступний крок або «Кінець»`, [id]);
    if(n.who && roles.length && !roles.includes(n.who)) add("info", "unknown_role", `Роль «${n.who}» у блоці ${txt(id)} не описана в ролях проєкту`, [id], {role:n.who});
  }
  if(flow.length > 3 && !flow.some(([, n]) => n.type === "terminal")) add("info", "no_terminal", "На схемі немає блоків «Старт/кінець»");
  const starts = flow.filter(([id, n]) => n.type === "terminal" && !inn.get(id).length && out.get(id).length).map(([id]) => id);
  if(starts.length){
    const seen = new Set(starts), st = [...starts];
    while(st.length){ const id = st.pop(); for(const [, e] of out.get(id) || []) if(!seen.has(e.to)){ seen.add(e.to); st.push(e.to); } }
    const lost = flow.filter(([id]) => !seen.has(id) && (inn.get(id).length || out.get(id).length)).map(([id]) => id);
    if(lost.length) add("info", "unreachable", `Від старту не досяжні ${lost.length} блок(и): ${lost.slice(0, 5).map(txt).join(", ")}`, lost.slice(0, 20));
  }
  // накладання: як на сервері (до 1500 блоків), але проходом по відсортованих за x — без перебору всіх пар
  const boxes = nodes.filter(([, n]) => n.type !== "zone").map(([id]) => [id, P(id)]).sort((p, q) => p[1].x - q[1].x);
  if(boxes.length < 1500) for(let i = 0; i < boxes.length; i++) for(let j = i + 1; j < boxes.length && boxes[j][1].x < boxes[i][1].x + boxes[i][1].w - 4; j++){
    const [a, A] = boxes[i], [b, B] = boxes[j];
    if(A.y < B.y + B.h - 4 && B.y < A.y + A.h - 4) add("warning", "overlap", `Блоки ${txt(a)} і ${txt(b)} накладаються`, [a, b]);
  }
  const rank = {error:0, warning:1, info:2};
  return issues.sort((a, b) => rank[a.level] - rank[b.level]);
}
/* виправлення в один клік: кожне — один запис в історії (Ctrl+Z скасовує) */
const VFIX = {
  decision_unlabeled:{label:"Підписати так / ні", run:x => { const id = x.nodes[0], o = [...S.edges].filter(([, e]) => e.from === id), used = new Set(o.map(([, e]) => (e.label || "").trim().toLowerCase())), free = ["так", "ні"].filter(l => !used.has(l));
    const ops = o.filter(([, e]) => !e.label).map(([eid, e]) => ({k:"e", id:eid, data:{...e, label:free.shift() || "інакше"}})); if(ops.length) commit(ops); }},
  decision_branches:{label:"Додати гілку", run:x => { const id = x.nodes[0], o = [...S.edges].filter(([, e]) => e.from === id), used = new Set(o.map(([, e]) => (e.label || "").trim().toLowerCase())), free = ["так", "ні"].filter(l => !used.has(l));
    // наявна гілка без підпису отримує «так», нова (до «Кінець») — «ні»: обидві підписані в тому ж записі
    const ops = o.filter(([, e]) => !e.label).map(([eid, e]) => ({k:"e", id:eid, data:{...e, label:free.shift() || "інакше"}}));
    quickAdd(id, o.length ? "right" : "bottom", null, {type:"terminal", text:"Кінець", label:free.shift() || "інакше", ops, quiet:true}); }},
  dead_end:{label:"Додати «Кінець»", run:x => quickAdd(x.nodes[0], "bottom", null, {type:"terminal", text:"Кінець", label:"", quiet:true})},
  unknown_role:{label:"Додати роль", run:x => { if(!ensureRoles([x.role])) return; S.vKey = null; render(); }},
  overlap:{label:"Розсунути", run:x => { const [a, b] = x.nodes.map(id => S.nodes.get(id)); if(!a || !b || b.locked) return; const B = P(x.nodes[1]), A = P(x.nodes[0]); const dy = A.y + A.h + 24 - B.y; commit([{k:"n", id:x.nodes[1], data:{...b, y:snapV(b.y + dy)}}, ...rigidEdgeOps(new Map([[x.nodes[1], [0, snapV(b.y + dy) - b.y]]]))]); }}
};
const VLEVELS = [["error", "Помилки"], ["warning", "Попередження"], ["info", "Поради"]];
/* перелік оновлюється після змін схеми (не частіше, ніж раз на 300 мс): лічильник на кнопці доку, панель і червоні позначки на блоках */
const vKey = () => S.pid + "|" + S.ver + "|" + (S.sheet || "") + "|" + rolesOf(proj()).map(r => r.name).join(",");
function validateTick(){
  if(vKey() === S.vKey || validateTick.t) return; // запланований перерахунок візьме найновіший стан
  validateTick.t = setTimeout(() => { validateTick.t = 0; if(!S.pid) return; S.vKey = vKey(); S.vIssues = validateScheme(); updateValidateBadge(); if(S.vOpen){ renderValidate(); renderOverlay(); } }, S.vOpen ? 120 : 300);
}
function updateValidateBadge(){
  const b = $("#dCheck"); if(!b) return; const n = (S.vIssues || []).filter(x => x.level !== "info").length, bd = $(".badge", b);
  bd.textContent = n > 99 ? "99+" : n; bd.hidden = !n; b.setAttribute("aria-label", "Перевірка схеми" + (n ? ": " + plural(n, "попередження", "попередження", "попереджень") : ""));
}
function openValidate(){ if(!S.pid) return; S.vOpen = true; S.vIssues = validateScheme(); updateValidateBadge(); renderValidate(); renderOverlay(); $("#dCheck")?.setAttribute("aria-pressed", "true"); const f = $("#vpanel [data-vi], #vpClose"); if(f) f.focus(); }
function closeValidate(){ S.vOpen = false; const el = $("#vpanel"), had = el && el.contains(document.activeElement); if(el) el.remove(); $("#dCheck")?.setAttribute("aria-pressed", "false"); if(S.pid) renderOverlay(); if(had) $("#dCheck")?.focus(); }
function renderValidate(){
  if(!S.vOpen || !S.pid) return;
  let el = $("#vpanel"); if(!el){ el = document.createElement("section"); el.id = "vpanel"; el.className = "vpanel"; el.setAttribute("aria-labelledby", "vpT"); $("#stage").appendChild(el); }
  const iss = S.vIssues || [], fk = focusKey(el);
  el.innerHTML = `<div class="vp-h"><h2 id="vpT">Перевірка схеми</h2><button class="ib" id="vpClose" aria-label="Закрити перевірку" data-tip="Закрити">${ic("x", "sm")}</button></div><div class="vp-b">` +
    (iss.length ? VLEVELS.map(([lv, t]) => { const a = iss.map((x, i) => [x, i]).filter(([x]) => x.level === lv); return a.length ? `<h3 class="lbl">${t} · ${a.length}</h3>` + a.map(([x, i]) => `<div class="vp-i ${lv}"><button class="vp-go" data-vi="${i}"${x.nodes.length ? "" : " disabled"}>${esc(x.message)}</button>${VFIX[x.code] && !S.ro ? `<button class="btn" data-vfix="${i}">${VFIX[x.code].label}</button>` : ""}</div>`).join("") : ""; }).join("")
      : `<p class="hint">Проблем не знайдено: схема цілісна.</p>`) + `</div>`;
  $("#vpClose", el).onclick = closeValidate;
  $$("[data-vi]", el).forEach(b => b.onclick = () => { const x = iss[+b.dataset.vi]; const ids = x.nodes.filter(id => S.nodes.has(id)); if(!ids.length) return; selectOnly(ids); if(ids.length > 1) fit(false, ids); else centerOn(ids[0]); });
  // подвійний клік чи застарілий перелік (перерахунок — через 120 мс) не повторюють виправлення: лише якщо проблема ще є
  $$("[data-vfix]", el).forEach(b => b.onclick = ev => { if(previewBlocked() || S.ro || ev.detail > 1) return; const x = iss[+b.dataset.vfix], k = x.code + "|" + x.nodes.join(); if(!validateScheme().some(y => y.code + "|" + y.nodes.join() === k)) return; VFIX[x.code].run(x); });
  el.onkeydown = ev => { if(ev.key === "Escape"){ ev.stopPropagation(); closeValidate(); } };
  tipNames(el); restoreFocus(el, fk);
  if(fk && !el.contains(document.activeElement)){ const f = $("[data-vi], #vpClose", el); if(f) f.focus({preventScroll:true}); } // виправлену проблему прибрано: фокус лишається в панелі
}
/* червоні (помилки й попередження) і жовті (поради) позначки на проблемних блоках, поки панель відкрита */
function validateOverlay(u){
  if(!S.vOpen || !S.vIssues) return ""; const lv = new Map();
  for(const x of S.vIssues) for(const id of x.nodes){ const cur = lv.get(id); if(!cur || (cur === "info" && x.level !== "info")) lv.set(id, x.level); }
  let o = ""; for(const [id, l] of lv){ const n = P(id); if(!n) continue; o += `<circle cx="${n.x - 3*u}" cy="${n.y - 3*u}" r="${6*u}" fill="var(--k-${l === "info" ? "amber" : "red"}-s)" stroke="var(--surface)" stroke-width="${2*u}" pointer-events="none" class="vdot"/>`; }
  return o;
}

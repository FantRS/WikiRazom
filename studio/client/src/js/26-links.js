/* ===================== links ===================== */
async function copyLink(nid){
  const url = blockLink(nid);
  if(!(await copyText(url, nid ? "Посилання на блок скопійовано" : "Посилання на проєкт скопійовано"))) showCopyDialog(url, "Посилання");
}
/* ---- переходи між аркушами (off-page connector) ----
   node.link: id проєкту — підсхема; «sheet:<id>» — аркуш цього проєкту; «node:<id>» — блок на будь-якому аркуші.
   Старі версії студії бачать такі посилання як «Підсхему видалено» і нічого не ламають */
function linkTarget(n){
  const l = n && n.link; if(typeof l !== "string" || !l) return null;
  if(l.startsWith("sheet:")){ const id = l.slice(6), s = sheetList().find(x => x.id === id); return {kind:"sheet", id, ok:!!s, label:s ? s.name : ""}; }
  if(l.startsWith("node:")){ const id = l.slice(5), t = S.allNodes.get(id); return {kind:"node", id, ok:!!t, label:t ? firstLine(t.text) || SHAPES[t.type].label : ""}; }
  const p = S.projects.get(l); return {kind:"proj", id:l, ok:!!p, label:p ? p.name : ""};
}
/* підпис значка на блоці: «Підсхема» або «→ «Повернення»»; maxW — щоб значок уміщався в праву половину блока (посередині низу — ручка розміру) */
function linkBadge(n, maxW){
  const t = linkTarget(n); if(!t) return null; if(t.kind === "proj") return {ok:t.ok, lbl:t.ok ? "Підсхема" : "Підсхему видалено"};
  if(!t.ok) return {ok:false, lbl:"Перехід видалено"};
  let a = Array.from(cut(t.label, 22)), full = "→ «" + t.label + "»", lbl = "→ «" + a.join("") + (a.length < Array.from(t.label).length ? "…" : "") + "»";
  if(maxW) while(a.length > 3 && mw(lbl, `600 11px ${FONT}`) + 30 > maxW){ a.pop(); lbl = "→ «" + a.join("").trimEnd() + "…»"; }
  return {ok:true, lbl, full};
}
function followLink(n){
  const t = linkTarget(n); if(!t) return;
  if(!t.ok){ toast(t.kind === "proj" ? "Підсхему не знайдено: можливо, її видалили" : t.kind === "sheet" ? "Аркуш не знайдено: можливо, його видалили" : "Блок не знайдено: можливо, його видалили"); return; }
  if(t.kind === "proj") go(t.id); else if(t.kind === "sheet"){ switchSheet(t.id); focusCanvas(); } else gotoNode(t.id);
}
/* звідки ведуть посилання «node:…» на блоки (для підпису «Сюди веде: …»): рахується раз на зміну схеми */
function inLinks(){
  const k = S.ver + "|" + S.pid; if(inLinks.k === k) return inLinks.m; const m = new Map();
  for(const [id, n] of S.allNodes) if(typeof n.link === "string" && n.link.startsWith("node:")){ const t = n.link.slice(5); if(!m.has(t)) m.set(t, []); m.get(t).push(id); }
  inLinks.k = k; inLinks.m = m; return m;
}
function inLinkLabel(id){ const src = inLinks().get(id); if(!src) return ""; const n = S.allNodes.get(src[0]); return "Сюди веде: «" + cut(firstLine(n && n.text) || "блок", 20) + "»" + (src.length > 1 ? " +" + (src.length - 1) : ""); }
/* вибір переходу: аркуш → увесь аркуш або конкретний блок на ньому */
function pickSheetLink(anchor, id){
  const set = v => { const c = S.nodes.get(id); if(c) commit([{k:"n", id, data:{...c, link:v}}]); renderInspector(true); };
  const shs = sheetList().filter(s => s.id !== (S.sheet || ""));
  if(!shs.length){ showMenu(anchor, [{mh:"Інших аркушів ще немає"}, {icon:"plus", label:"Новий аркуш…", act:() => addSheet(false)}]); return; }
  showMenu(anchor, [{mh:"Перехід на аркуш"}, ...shs.map(s => ({icon:"template", label:s.name, act:() => {
    const known = new Set(sheetList().map(x => x.id)), ns = [...S.allNodes].filter(([, n]) => (n.sheet && known.has(n.sheet) ? n.sheet : "") === s.id && n.type !== "zone").sort((a, b) => (a[1].type === "terminal" ? 0 : 1) - (b[1].type === "terminal" ? 0 : 1) || a[1].y - b[1].y).slice(0, 25);
    showMenu(anchor, [{mh:"«" + s.name + "»"}, {icon:"template", label:"Увесь аркуш", act:() => set("sheet:" + s.id)}, ...(ns.length ? [{sep:true}, {mh:"До блока"}] : []), ...ns.map(([nid, n]) => ({icon:"s_" + n.type, label:cut(firstLine(n.text) || SHAPES[n.type].label, 50), act:() => set("node:" + nid)}))]);
  }}))]);
}

/* ===================== focus & filters ===================== */
function setFocus(id){
  const set = new Set([id]); const q = [id];
  while(q.length){ const c = q.shift(); for(const e of S.edges.values()) if(e.from === c && !set.has(e.to)){ set.add(e.to); q.push(e.to); } }
  for(const e of S.edges.values()) if(e.style === "dotted" && (set.has(e.to) || set.has(e.from))){ set.add(e.from); set.add(e.to); }
  S.focusSet = set; S.focusFrom = id; S.filter = null; updateFilterBtn(); render();
}
function clearDim(){ S.focusSet = null; S.filter = null; updateFilterBtn(); render(); }
function updateFilterBtn(){ const b = $("#dFilter"); if(b) b.setAttribute("aria-pressed", String(!!(S.focusSet || S.filter))); dimBanner(); }
/* банер стану фільтра чи фокуса: що показано, скільки, і як вийти */
function dimBanner(){
  if(S.present || S.following || (!S.filter && !S.focusSet)){ if(BAN.has("filter")) hideBanner("filter"); return; }
  const btn = [{label:"Скинути", act:clearDim}];
  if(S.filter){
    const f = S.filter, label = f.k === "q" ? "відкриті питання" : f.k === "cm" ? "блоки з коментарями" : f.k === "task" ? "відкриті задачі" : f.k === "who" ? f.v : f.k === "st" ? (STATUS[f.v] || f.v) : "";
    let all = 0, shown = 0; for(const [id, n] of S.nodes) if(n.type !== "zone"){ all++; if(!isDim(id, n)) shown++; }
    const html = `Показано: <b>${esc(label)}</b> · ${shown} з ${all}`;
    if(!BAN.has("filter") || BAN.get("filter").html !== html) setBanner("filter", html, btn);
  } else {
    const n = S.nodes.get(S.focusFrom), html = `Фокус: шлях від «${esc(firstLine(n && n.text).slice(0, 40) || "блока")}» · ${plural(S.focusSet.size, "блок", "блоки", "блоків")} · Esc — вийти`;
    if(!BAN.has("filter") || BAN.get("filter").html !== html) setBanner("filter", html, btn);
  }
}
function filterMenu(anchor){
  const p = proj() || {}; const f = S.filter || {};
  showMenu(anchor, [
    {mh:"Показати лише"},
    {icon:"s_question", label:"Відкриті питання", on:f.k === "q", act:() => { S.filter = {k:"q"}; S.focusSet = null; updateFilterBtn(); render(); }},
    {icon:"comment", label:"Блоки з коментарями", on:f.k === "cm", act:() => { S.filter = {k:"cm"}; S.focusSet = null; updateFilterBtn(); render(); }},
    {icon:"task", label:"Відкриті задачі", on:f.k === "task", act:() => { S.filter = {k:"task"}; S.focusSet = null; updateFilterBtn(); render(); }},
    ...(rolesOf(p).length ? [{sep:true}, {mh:"За роллю"}, ...rolesOf(p).map(r => ({dot:r.color, label:r.name, on:f.k === "who" && f.v === r.name, act:() => { S.filter = {k:"who", v:r.name}; S.focusSet = null; updateFilterBtn(); render(); }}))] : []),
    {sep:true}, {mh:"За статусом"},
    ...Object.entries(STATUS).filter(([k]) => k).map(([k, v]) => ({dot:STATUS_BADGE[k][0], label:v, on:f.k === "st" && f.v === k, act:() => { S.filter = {k:"st", v:k}; S.focusSet = null; updateFilterBtn(); render(); }})),
    ...((S.filter || S.focusSet) ? [{sep:true}, {icon:"x", label:"Скинути фільтр і фокус", key:"Esc", act:clearDim}] : [])
  ]);
}

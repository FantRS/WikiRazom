/* ===================== групи та блокування ===================== */
function lockFilter(ops){
  let blocked = 0;
  const out = ops.filter(o => {
    if(o.k !== "n") return true;
    const cur = S.allNodes.get(o.id);
    if(!cur || !cur.locked) return true;
    if(o.data && !o.data.locked) return true;
    blocked++; return false;
  });
  if(blocked) toast(blocked === 1 ? "Блок заблоковано: спершу розблокуйте його" : "Заблоковані блоки не змінено: спершу розблокуйте їх");
  return out;
}
const isLocked = id => { const n = S.nodes.get(id); return !!(n && n.locked); };
function expandGroup(ids){
  const s = new Set(ids);
  for(const id of ids){ const g = (S.nodes.get(id) || {}).group; if(g) for(const [oid, o] of S.nodes) if(o.group === g) s.add(oid); }
  return [...s];
}
function groupBoxes(){
  const by = new Map();
  for(const id of S.sel){ const g = (S.nodes.get(id) || {}).group; if(g) by.set(g, []); }
  if(!by.size) return [];
  for(const [nid, n] of S.nodes){ const a = n.group && by.get(n.group); if(a) a.push(nid); } // один прохід по схемі для всіх груп
  return [...by.values()].map(ids => bbox(ids)).filter(Boolean);
}
function groupSel(){
  if(S.ro) return; const ids = [...S.sel]; if(ids.length < 2){ toast("Виділіть щонайменше два блоки"); return; }
  const g = uid("g");
  commit(ids.map(id => ({k:"n", id, data:{...S.nodes.get(id), group:g}})));
  toast("Згруповано: клік по одному блоку виділяє всю групу, Alt+клік — окремий блок"); renderInspector(true);
}
function ungroupSel(){
  if(S.ro) return; const gs = new Set([...S.sel].map(id => (S.nodes.get(id) || {}).group).filter(Boolean));
  if(!gs.size){ toast("У виділенні немає груп"); return; }
  commit([...S.nodes].filter(([, n]) => gs.has(n.group)).map(([id, n]) => { const d = {...n}; delete d.group; return {k:"n", id, data:d}; }));
  renderInspector(true);
}
function toggleLockSel(){
  if(S.ro || !S.sel.size) return;
  const ns = [...S.sel].map(id => [id, S.nodes.get(id)]).filter(([, n]) => n);
  const lock = !ns.every(([, n]) => n.locked);
  commit(ns.map(([id, n]) => { const d = {...n}; if(lock) d.locked = true; else delete d.locked; return {k:"n", id, data:d}; }));
  toast(lock ? "Заблоковано: блоки не можна посунути, змінити чи видалити" : "Розблоковано"); renderInspector(true);
}
function lockBadge(x, y){
  return `<g pointer-events="none" transform="translate(${x + 6} ${y + 6})" fill="none" stroke="var(--k-grey-s)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity=".9"><rect x="0" y="5.5" width="11" height="8" rx="2" fill="var(--surface)"/><path d="M2.5 5.5V3.8a3 3 0 0 1 6 0v1.7"/></g>`;
}

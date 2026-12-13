/* ===================== reactions ===================== */
function recountReactions(){
  const m = new Map(); for(const v of (S.votes || new Map()).values()){ if(!S.nodes.has(v.node) || !REACT[v.v]) continue; const o = m.get(v.node) || {up:0, q:0, down:0}; o[v.v]++; m.set(v.node, o); }
  S.rcount = m;
}
function reactMenu(anchor, nid){
  if(S.ro || previewBlocked()) return; const key = nid + "__" + (S.me || "local"); const mine = S.votes && S.votes.get(key);
  const set = v => { const pid = S.pid; S.votes = S.votes || new Map(); if(mine && mine.v === v){ S.votes.delete(key); enqueueOp({op:"delete", col:`projects/${pid}/votes`, id:key}); } else { const d = {node:nid, by:S.me || null, v, at:Date.now()}; S.votes.set(key, d); enqueueOp({op:"set", col:`projects/${pid}/votes`, id:key, data:d}); } render(); };
  const rc = (S.rcount && S.rcount.get(nid)) || {};
  showMenu(anchor, [{mh:"Ваша реакція"}, ...Object.entries(REACT).map(([k, [e, l]]) => ({label:`${e}  ${l}${rc[k] ? " · " + rc[k] : ""}`, on:mine && mine.v === k, act:() => set(k)}))]);
}

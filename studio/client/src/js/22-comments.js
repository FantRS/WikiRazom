/* ===================== comments ===================== */
function nodeComments(nid){ return [...S.comments.entries()].filter(([,c]) => c.node === nid).sort((a,b) => (a[1].at || 0) - (b[1].at || 0)); }
function recountComments(){ const m = new Map(); for(const c of S.comments.values()) if(!c.resolved && S.nodes.has(c.node)) m.set(c.node, (m.get(c.node) || 0) + 1); S.ccount = m; }
function whoName(by){ if(!by && LIVE && S.me) return "Учасник"; if(!by || by === S.me) return (S.prof[by] && S.prof[by].name) ? S.prof[by].name + " (ви)" : "Ви"; const p = S.prof[by]; return (p && p.name) || "Учасник"; }
function avatarHTML(by){ const p = by && S.prof[by]; return p && p.avatarUrl ? `<img src="${esc(p.avatarUrl)}" alt="">` : `<span class="av">${esc(whoName(by).slice(0, 1))}</span>`; }
function needProfiles(ids, then){
  const miss = [...new Set(ids)].filter(id => id && !S.prof[id]);
  if(!USER || !miss.length) return;
  USER.profiles(miss).then(r => { S.prof = {...S.prof, ...r}; then && then(); }).catch(() => {});
}
function cPut(id, data){
  if(S.ro || previewBlocked()) return;
  if(data) S.comments.set(id, data); else S.comments.delete(id);
  const pid = S.pid; enqueueOp(data ? {op:"set", col:`projects/${pid}/comments`, id, data} : {op:"delete", col:`projects/${pid}/comments`, id});
  render(); renderComments();
}
/* зміна окремих полів (напр. «вирішено»): update не воскрешає видалений коментар, а сервер дозволяє його не лише автору */
function cPatch(id, patch){ if(S.ro || previewBlocked()) return; const c = S.comments.get(id); if(!c) return; S.comments.set(id, {...c, ...patch}); enqueueOp({op:"update", col:`projects/${S.pid}/comments`, id, data:patch}); render(); renderComments(); }
function commentsHTML(nid){
  const all = nodeComments(nid), open = all.filter(([,c]) => !c.resolved), res = all.filter(([,c]) => c.resolved);
  const item = ([id, c]) => `<div class="cm${c.resolved ? " res" : ""}">${avatarHTML(c.by)}<div class="cm-b"><div class="cm-h"><b>${esc(whoName(c.by))}</b><span>${esc(ago(c.at))}</span></div><div class="cm-t">${esc(c.text).replace(/(^|\s)(@(?:[^\s@,.;:!?&]|&#?\w+;)+(?: [А-ЯЇІЄҐA-Z](?:[^\s@,.;:!?&]|&#?\w+;)*)?)/g, '$1<b style="color:var(--accent)">$2</b>')}</div>` +
    (S.ro ? "" : `<div class="cm-a"><button data-cres="${esc(id)}">${c.resolved ? "Відкрити знову" : "Позначити вирішеним"}</button>${(c.by && c.by === S.me) || (!c.by && !S.me) ? `<button data-cdel="${esc(id)}">Видалити</button>` : ""}</div>`) + `</div></div>`;
  let h = open.length ? open.map(item).join("") : `<p class="hint">${res.length ? "Усі коментарі вирішено." : "Ще немає коментарів. Поставте питання або залиште уточнення до цього кроку."}</p>`;
  if(res.length) h += `<button class="btn ghost" data-ctoggle style="align-self:flex-start">${S.showResolved ? "Сховати вирішені" : "Показати вирішені (" + res.length + ")"}</button>` + (S.showResolved ? res.map(item).join("") : "");
  return h;
}
function renderComments(){
  if(S.sel.size !== 1){ renderCommentOverview(); return; }
  const box = $("#cList", insp); if(!box) return;
  const nid = [...S.sel][0];
  box.innerHTML = commentsHTML(nid);
  const cnt = $("#cCount", insp); if(cnt){ recountComments(); const n = S.ccount.get(nid) || 0; cnt.textContent = n || ""; cnt.hidden = !n; }
  $$("[data-cres]", box).forEach(b => b.addEventListener("click", () => { const c = S.comments.get(b.dataset.cres); if(c) cPatch(b.dataset.cres, {resolved:!c.resolved}); }));
  $$("[data-cdel]", box).forEach(b => b.addEventListener("click", () => cPut(b.dataset.cdel, null)));
  const tg = $("[data-ctoggle]", box); if(tg) tg.addEventListener("click", () => { S.showResolved = !S.showResolved; renderComments(); });
  needProfiles(nodeComments(nid).map(([,c]) => c.by), renderComments);
}
function renderCommentOverview(){
  const box = $("#cOverview", insp); if(!box) return;
  const rows = [...(S.ccount || new Map())].filter(([nid]) => S.nodes.has(nid)).sort((a,b) => b[1] - a[1]);
  box.innerHTML = rows.length ? capList(rows, "showAllC").map(([nid, c]) => `<button class="cgroup" data-cgo="${esc(nid)}">${ic("comment","sm")}<span>${esc(firstLine(S.nodes.get(nid).text) || "(без тексту)")}</span><b class="cnt">${c}</b></button>`).join("") + moreBtn(rows, "showAllC")
    : `<p class="hint">Немає відкритих коментарів. Виділіть блок і натисніть <span class="kbd">C</span>, щоб прокоментувати.</p>`;
  $$("[data-showall]", box).forEach(b => b.addEventListener("click", () => { S.showAllC = true; renderInspector(true); }));
  $$("[data-cgo]", box).forEach(b => b.addEventListener("click", () => { selectOnly([b.dataset.cgo]); centerOn(b.dataset.cgo); openComments(); }));
}
function liveComments(nid){
  const inp = $("#cIn", insp), btn = $("#cSend", insp);
  const ment = new Map();
  const send = () => { const t = inp.value.trim(); if(!t) return;
    const ids = [...ment].filter(([name]) => t.includes("@" + name)).map(([, id]) => id); cPut(uid("c"), {node:nid, text:t.slice(0, 4000), by:S.me || null, at:Date.now(), resolved:false, mentions:ids}); inp.value = ""; ment.clear(); inp.focus(); };
  if(inp) mentionBox(inp, ment);
  if(btn) btn.addEventListener("click", send);
  if(inp) inp.addEventListener("keydown", e => { if(e.key === "Enter" && (e.ctrlKey || e.metaKey)){ e.preventDefault(); send(); } });
  renderComments();
}
function openComments(){
  if(S.sel.size !== 1) return;
  S.itab = "details";
  if(!S.inspOpen) toggleInsp(true); else renderInspector(true);
  requestAnimationFrame(() => { const sec = $("#cSec", insp); if(sec) insp.scrollTo({top:insp.scrollTop + sec.getBoundingClientRect().top - insp.getBoundingClientRect().top - (($(".insp-h", insp) || {}).offsetHeight || 0), behavior:REDUCED.matches ? "auto" : "smooth"}); const i = $("#cIn", insp); if(i) i.focus({preventScroll:true}); });
}

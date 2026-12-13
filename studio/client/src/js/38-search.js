/* ===================== search ===================== */
/* пошук по всіх аркушах: текст, опис, відповідальний, статус і поля даних блоків, підписи стрілок, коментарі.
   Шаблон ARIA combobox (combo у 37): ↑ ↓ — вибір, Enter — перейти (на потрібний аркуш), кількість знайденого — оголошується */
function searchHits(q){
  const shs = sheetList(), known = new Set(shs.map(s => s.id)), shName = new Map(shs.map(s => [s.id, s.name])), multi = shs.length > 1, cur = S.sheet || "";
  const sof = n => n && n.sheet && known.has(n.sheet) ? n.sheet : "";
  const nodes = [], edges = [], coms = [];
  for(const [id, n] of S.allNodes){
    if(q ? !match(q, n.text, n.details, n.who, n.status && STATUS[n.status], ...(n.fields ? Object.values(n.fields) : [])) : sof(n) !== cur) continue;
    // що саме збіглося, якщо не текст: роль, поле даних, статус, опис
    const det = n.details ? String(n.details) : "", di = q ? det.toLowerCase().indexOf(q) : -1;
    const fv = q && !match(q, n.text) ? [n.who, ...(n.fields ? Object.values(n.fields) : []), n.status && STATUS[n.status]].find(v => v != null && v !== "" && match(q, v)) ?? (di >= 0 ? "…" + det.slice(Math.max(0, di - 12), di + q.length + 20) : null) : null;
    nodes.push({k:"n", id, sh:sof(n), n, hint:fv != null ? String(fv) : n.who || ""});
  }
  if(q){
    for(const [id, e] of S.allEdges) if(e.label && match(q, e.label)){ const a = S.allNodes.get(e.from), b = S.allNodes.get(e.to); if(a && b) edges.push({k:"e", id, sh:sof(a), e, a, b}); }
    for(const [id, c] of S.comments) if(c && c.text && match(q, c.text)){ const n = S.allNodes.get(c.node); if(n) coms.push({k:"c", id, sh:sof(n), c, n}); }
  }
  const byCur = (x, y) => (x.sh === cur ? 0 : 1) - (y.sh === cur ? 0 : 1);
  const chip = sh => multi && sh !== cur ? `<span class="chip">${esc(shName.get(sh) || "?")}</span>` : "";
  const T = s => `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">${s}</span>`;
  return [...nodes.sort(byCur).slice(0, 60).map(h => ({...h, attrs:` data-hit="${esc(h.id)}" data-k="n"`, html:`${ic("s_" + h.n.type, "sm")}${T(hl(firstLine(h.n.text) || "(без тексту)", q))}${h.hint ? `<span class="kbd">${hl(cut(h.hint, 40), q)}</span>` : ""}${chip(h.sh)}`})),
    ...edges.sort(byCur).slice(0, 30).map(h => ({...h, attrs:` data-hit="${esc(h.id)}" data-k="e"`, html:`${ic("link", "sm")}${T(`${hl(h.e.label, q)} <small class="hint">${esc(cut(firstLine(h.a.text), 24))} → ${esc(cut(firstLine(h.b.text), 24))}</small>`)}<span class="kbd">підпис стрілки</span>${chip(h.sh)}`})),
    ...coms.sort(byCur).slice(0, 30).map(h => ({...h, attrs:` data-hit="${esc(h.id)}" data-k="c"`, html:`${ic("comment", "sm")}${T(`${hl(cut(h.c.text, 80), q)} <small class="hint">${esc(cut(firstLine(h.n.text), 30))}</small>`)}<span class="kbd">коментар</span>${chip(h.sh)}`}))];
}
function openSearch(){
  openModal(`<div class="dlg" role="dialog" aria-label="Пошук на схемі"><div class="dlg-h"><h2>Пошук на схемі</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><label class="search" style="width:100%">${ic("search")}<input class="fld" id="sq" placeholder="Текст, дані, відповідальний, підпис, коментар…" role="combobox" aria-label="Пошук на схемі" aria-controls="sres" aria-expanded="true" aria-autocomplete="list" autocomplete="off"></label><div class="results" id="sres" role="listbox" aria-label="Знайдене"></div><p class="hint">Шукає на всіх аркушах · ↑ ↓ — вибір · Enter — перейти</p></div></div>`, m => {
    const inp = $("#sq", m);
    const pick = h => {
      closeModal();
      if(h.sh !== (S.sheet || "")) switchSheet(h.sh);
      if(h.k === "e"){ if(!S.edges.has(h.id)) return; selectOnly([], h.id); const g = edgeGeom(S.edges.get(h.id)); if(g){ const r = svg.getBoundingClientRect(), k = S.view.k < .6 ? .9 : S.view.k; animateView({k, x:r.width/2 - g.mid[0]*k, y:r.height/2 - g.mid[1]*k}); } focusCanvas(); return; }
      const nid = h.k === "c" ? h.c.node : h.id; if(!S.nodes.has(nid)) return;
      selectOnly([nid]); centerOn(nid);
      if(h.k === "c") openComments(); else focusCanvas();
    };
    combo(inp, $("#sres", m), "sr", searchHits, pick, n => plural(n, "збіг", "збіги", "збігів")); inp.focus();
  });
}

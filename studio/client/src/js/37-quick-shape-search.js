/* ===================== quick shape search ===================== */
/* спільний ARIA combobox (пошук, швидке додавання, команди): поле керує списком (listbox), ↑ ↓ — вибір по колу (aria-activedescendant), Enter — дія.
   get(q) повертає рядки {html, ...} і заголовки секцій {mh}; pick(рядок) — дія; noun(n) — як оголосити кількість знайденого */
function combo(inp, L, pfx, get, pick, noun){
  let idx = 0, hits = [];
  const mark = () => { const os = $$("[data-ci]", L); os.forEach((b, i) => { b.classList.toggle("on", i === idx); b.setAttribute("aria-selected", String(i === idx)); }); const a = os[idx]; if(a){ inp.setAttribute("aria-activedescendant", a.id); a.scrollIntoView({block:"nearest"}); } else inp.removeAttribute("aria-activedescendant"); };
  const run = () => {
    const q = inp.value.trim().toLowerCase(), rows = get(q); hits = rows.filter(r => !r.mh); idx = 0; let i = 0;
    L.innerHTML = hits.length ? rows.map(r => r.mh ? `<div class="mh" role="presentation">${esc(r.mh)}</div>` : `<button class="mi" type="button" role="option" tabindex="-1" id="${pfx}-${i}" data-ci="${i++}"${r.attrs || ""} aria-selected="false">${r.html}</button>`).join("") : `<p class="hint" role="presentation">Нічого не знайдено.</p>`;
    $$("[data-ci]", L).forEach(b => b.addEventListener("click", () => pick(hits[+b.dataset.ci])));
    mark();
    clearTimeout(run.t); run.t = setTimeout(() => { if(q) announce(hits.length ? "Знайдено " + (noun ? noun(hits.length) : hits.length) : "Нічого не знайдено"); }, 450);
  };
  inp.addEventListener("input", run);
  inp.addEventListener("keydown", e => {
    if(e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); if(hits.length){ idx = (idx + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; mark(); } }
    else if(e.key === "Enter"){ e.preventDefault(); if(hits[idx]) pick(hits[idx]); }
  });
  run(); return run;
}
/* збіг із підсвіченим фрагментом: <mark> навколо знайденого (без урахування регістру) */
function hl(text, q){ const s = String(text || ""), i = q ? s.toLowerCase().indexOf(q) : -1; return i < 0 ? esc(s) : esc(s.slice(0, i)) + "<mark>" + esc(s.slice(i, i + q.length)) + "</mark>" + esc(s.slice(i + q.length)); }
const match = (q, ...vs) => !q || vs.some(v => v != null && String(v).toLowerCase().includes(q));
/* нещодавні команди (лише в цьому браузері): перші в палітрі */
function cmdRecent(id){ let a = []; try{ a = JSON.parse(localStorage.getItem("studio-cmd-recent") || "[]"); if(!Array.isArray(a)) a = []; }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } if(id){ a = [id, ...a.filter(x => x !== id)].slice(0, 6); try{ localStorage.setItem("studio-cmd-recent", JSON.stringify(a)); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } } return a; }
/* швидке додавання («/», правий клік) і палітра команд (Ctrl+K: дії, перехід до блоків, аркушів і проєктів, фігури) */
function quickShape(at, cmd){
  if(S.ro && !cmd) return;
  const extras = [{k:"list", label:"Вставити список кроків", icon:"list", kw:"список кроки вставити текст протокол"}, {k:"tpl", label:"Вставити фрагмент або шаблон", icon:"copy", kw:"шаблон фрагмент"}, {k:"ai", label:"Помічник Claude", icon:"sparkle", kw:"помічник ai claude схема протокол"}];
  const shapes = S.ro ? [] : SHAPE_KEYS.map((k, i) => ({k, label:SHAPES[k].label, icon:"s_" + k, kw:SHAPES[k].label.toLowerCase() + " " + k + " фігура додати", key:String(i+1)})).concat(extras);
  const row = (it, q) => ({...it, html:`${ic(it.icon, "sm")}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${hl(it.label, q)}</span>${it.sub ? `<span class="chip">${esc(it.sub)}</span>` : ""}${it.key ? `<span class="kbd" aria-hidden="true">${esc(macKeys(it.key.replace(/[[\]]/g, "")))}</span>` : ""}`});
  const get = q => {
    if(!cmd) return shapes.filter(it => match(q, it.kw, it.label)).map(it => row(it, q));
    const acts = ACTIONS.filter(a => a.act && a.pal !== false && (!a.when || a.when()) && match(q, a.label, a.kw)).map(a => ({...a, k:"act"}));
    const rec = cmdRecent(), out = [];
    const recent = q ? [] : rec.map(id => acts.find(a => a.id === id)).filter(Boolean);
    if(recent.length) out.push({mh:"Нещодавні"}, ...recent.map(a => row(a, q)));
    const rest = acts.filter(a => !recent.includes(a)); if(rest.length) out.push({mh:"Дії"}, ...rest.map(a => row(a, q)));
    if(q){
      const gos = [];
      const shName = new Map(sheetList().map(s => [s.id, s.name]));
      for(const [id, n] of S.allNodes){ if(gos.length >= 12) break; if(n.type !== "zone" && match(q, n.text)) gos.push({k:"node", id, icon:"s_" + n.type, label:firstLine(n.text) || "(без тексту)", sub:shName.size > 1 ? shName.get(n.sheet && shName.has(n.sheet) ? n.sheet : "") : ""}); }
      for(const s of sheetList()) if(s.id !== (S.sheet || "") && match(q, s.name, "аркуш")) gos.push({k:"sheet", id:s.id, icon:"template", label:"Аркуш «" + s.name + "»"});
      for(const [pid, p] of S.projects) if(pid !== S.pid && !p.deletedAt && match(q, p.name) && gos.length < 24) gos.push({k:"proj", id:pid, icon:"folder", label:p.name, sub:"проєкт"});
      if(gos.length) out.push({mh:"Перейти"}, ...gos.map(it => row(it, q)));
    }
    const sh = shapes.filter(it => q && match(q, it.kw, it.label)); if(sh.length) out.push({mh:"Додати фігуру"}, ...sh.map(it => row(it, q)));
    return out;
  };
  openModal(`<div class="dlg" role="dialog" aria-label="${cmd ? "Команди" : "Швидке додавання"}"><div class="dlg-b" style="padding-top:18px"><label class="search" style="width:100%">${ic("search")}<input class="fld" id="qsIn" placeholder="${cmd ? "Дія, блок, аркуш або фігура…" : "Що додати? Напр.: рішення, питання, зона…"}" autocomplete="off" role="combobox" aria-label="${cmd ? "Команда" : "Що додати"}" aria-controls="qsL" aria-expanded="true" aria-autocomplete="list"></label><div class="qs-list" id="qsL" role="listbox" aria-label="${cmd ? "Дії, переходи та фігури" : "Фігури та дії"}"></div><p class="hint">↑ ↓ — вибір · Enter — ${cmd ? "виконати" : "додати"} · Esc — закрити</p></div></div>`, m => {
    const inp = $("#qsIn", m);
    const pick = it => {
      if(!it) return; closeModal();
      if(it.k === "act"){ cmdRecent(it.id); return it.act(); }
      if(it.k === "node") return gotoNode(it.id);
      if(it.k === "sheet"){ switchSheet(it.id); return focusCanvas(); }
      if(it.k === "proj") return go(it.id);
      if(it.k === "list") return pasteListDialog(at);
      if(it.k === "tpl") return fragmentsMenu(null, at);
      if(it.k === "ai") return openAssistant();
      if(at) addNodeAt(it.k, at[0], at[1], it.k !== "zone"); else addNodeCenter(it.k);
    };
    combo(inp, $("#qsL", m), "qs", get, pick); inp.focus();
  });
}
/* перейти до блока на будь-якому аркуші: аркуш, виділення, центр */
function gotoNode(id){ const n = S.allNodes.get(id); if(!n) return; const sh = n.sheet && sheetList().some(s => s.id === n.sheet) ? n.sheet : ""; if(sh !== (S.sheet || "")) switchSheet(sh); if(!S.nodes.has(id)) return; selectOnly([id]); centerOn(id); focusCanvas(); }

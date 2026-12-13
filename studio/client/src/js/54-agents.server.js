/* ===================== агенти: пропозиції на погодження, пакети змін з відкатом ===================== */
/* Лише власний сервер: у claude.ai агенти працюють через базу напряму, без цих механізмів */
function watchProposals(pid){
  if(!SELF) return;
  S.unsubs.push(col(`projects/${pid}/proposals`).onSnapshot(sn => {
    if(S.pid !== pid) return;
    S.proposals = sn.docs.map(d => ({id:d.id, ...d.data()})).filter(p => p.status === "open").sort((a, b) => (a.at || 0) - (b.at || 0));
    if(S.preview && !S.proposals.some(p => p.id === S.preview.id)) stopPreview(true);
    renderProposalBar();
  }, () => {}));
}
function renderProposalBar(){
  let b = $("#propBar");
  if(!S.proposals.length || S.preview || !S.pid){ if(b) b.hidden = true; return; }
  if(!b){ b = document.createElement("button"); b.id = "propBar"; b.className = "prop-bar"; $("#stage").appendChild(b); b.addEventListener("click", openProposals); }
  const n = S.proposals.length, last = S.proposals[n - 1];
  b.innerHTML = `${ic("sparkle", "sm")}<span>${n === 1 ? `${esc(last.name || "Агент")} пропонує зміни` : `Пропозицій від агентів: ${n}`}</span>`;
  b.hidden = false;
}
function proposalOps(pr){ return (pr.ops || []).filter(o => /^projects\/[^/]+\/(nodes|edges)\/[^/]+$/.test(o.path || "")); }
function opsSummary(pr){
  let a = 0, u = 0, d = 0;
  for(const o of proposalOps(pr)) if(/\/nodes\//.test(o.path)){ if(o.op === "delete") d++; else if(o.op === "update" || S.allNodes.has(o.path.split("/").pop())) u++; else a++; }
  return [a && `+${a} блоків`, u && `змінено ${u}`, d && `видалено ${d}`].filter(Boolean).join(" · ") || "стрілки";
}
function openProposals(){
  const list = S.proposals;
  openModal(`<div class="dlg" role="dialog" aria-label="Пропозиції агентів"><div class="dlg-h"><h2>Пропозиції агентів</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Агент підготував зміни, але не вносив їх. Перегляньте їх на полотні й вирішіть. Після прийняття зміни потрапляють в історію й їх можна відкотити.</p>
    ${list.length ? list.map(p => `<div class="vitem"><div class="meta"><div class="nm">${esc(p.summary || "Зміни схеми")}</div><div class="dt">${esc(p.name || "Агент")} · ${esc(ago(p.at))} · ${esc(opsSummary(p))}</div></div>
      <div class="vacts"><button class="btn" data-pv="${esc(p.id)}">Переглянути</button>${S.ro ? "" : `<button class="btn primary" data-pa="${esc(p.id)}">Прийняти</button><button class="ib danger" data-pr="${esc(p.id)}" aria-label="Відхилити" data-tip="Відхилити" data-tip-pos="top">${ic("x")}</button>`}</div></div>`).join("") : `<p class="hint">Відкритих пропозицій немає.</p>`}</div></div>`, m => {
    $$("[data-pv]", m).forEach(b => b.addEventListener("click", () => { const p = S.proposals.find(x => x.id === b.dataset.pv); if(p){ closeModal(); startPreview(p); } }));
    $$("[data-pa]", m).forEach(b => b.addEventListener("click", () => decideProposal(b.dataset.pa, true)));
    $$("[data-pr]", m).forEach(b => b.addEventListener("click", () => decideProposal(b.dataset.pr, false)));
  });
}
async function decideProposal(id, accept, force){
  const pid = S.pid;
  try{
    const r = await api("POST", `projects/${encodeURIComponent(pid)}/proposals/${encodeURIComponent(id)}/${accept ? "accept" : "reject"}`, force ? {force:true} : {});
    if(S.preview && S.preview.id === id) stopPreview(true);
    // прийняті зміни вносить сервер (вони не в локальному Ctrl+Z): «Повернути» відкочує їхній пакет змін
    const cs = accept && r && r.changeset, revert = cs && (async () => { try{ const x = await api("POST", `projects/${encodeURIComponent(pid)}/changesets/${encodeURIComponent(cs)}/revert`, {}); toast(`Відкочено: ${plural(x.ops, "зміна", "зміни", "змін")}`); }catch(e){ toast(e.message, {error:true}); } });
    closeModal(); toast(accept ? "Зміни агента внесено. Їх можна відкотити у «Версії → Зміни агентів»" : "Пропозицію відхилено", revert ? {action:{label:"Повернути", run:revert}} : {});
  }catch(e){
    if(e.status === 409 && accept && !force && confirm((e.serverMessage || "Поки пропозиція чекала, схему змінили.") + "\n\nПрийняти все одно?")) return decideProposal(id, true, true);
    toast(e.message);
  }
}
/* Попередній перегляд: зміни пропозиції накладаються на схему лише на екрані */
function previewMaps(){
  const P0 = S.preview; if(!P0) return null;
  const nodes = new Map(S.allNodes), edges = new Map(S.allEdges);
  for(const o of P0.ops){
    const m = /^projects\/[^/]+\/(nodes|edges)\/([^/]+)$/.exec(o.path); if(!m) continue;
    const map = m[1] === "nodes" ? nodes : edges, id = m[2];
    if(o.op === "delete"){ map.delete(id); continue; }
    const base = o.op === "update" ? map.get(id) : {};
    if(o.op === "update" && !base) continue;
    const d = mergePatch(clone(base) || {}, o.data || {});
    map.set(id, m[1] === "nodes" ? cleanNode(d) : cleanEdge(d));
  }
  return {nodes, edges};
}
function previewDiff(){
  const P0 = S.preview; if(!P0) return;
  const cur = S.sheet || "", added = new Set(), changed = new Set(), removed = [];
  const body = n => JSON.stringify({...n, x:0, y:0, w:0, h:0});
  for(const [id, n] of S.nodes){ const o = S.allNodes.get(id); if(!o) added.add(id); else if(body(o) !== body(n)) changed.add(id); }
  for(const [id, o] of S.allNodes) if((o.sheet || "") === cur && !S.nodes.has(id)) removed.push(o);
  S.diff = {added, changed, removed, name:"пропозиція"};
}
function startPreview(pr){
  S.preview = {id:pr.id, ops:proposalOps(pr), name:pr.name || "Агент", summary:pr.summary || ""};
  S.sel.clear(); S.selEdge = null;
  applySheet(); render(); renderInspector(true); renderProposalBar();
  const bnr = () => {
    const id = S.preview.id;
    setBanner("preview", `<span class="bn-h">${ic("sparkle", "sm")} <b>${esc(S.preview.name)}</b> пропонує: ${esc(S.preview.summary || "зміни схеми")}</span>${diffChips(S.diff.added.size, S.diff.changed.size, S.diff.removed.length)}`,
      (S.ro ? [] : [{id:"pvA", cls:"btn primary", label:"Прийняти", act:() => decideProposal(id, true)}, {id:"pvR", label:"Відхилити", act:() => decideProposal(id, false)}]).concat([{id:"pvX", cls:"btn ghost", label:"Закрити", act:() => stopPreview()}]));
  };
  bnr(); S.preview.banner = bnr;
  if(S.diff.added.size || S.diff.changed.size){ const ids = [...S.diff.added, ...S.diff.changed]; try{ fit(true, ids); }catch(e){ /* полотно ще не готове */ } }
}
function stopPreview(silent){
  if(!S.preview) return;
  S.preview = null; S.diff = null; hideBanner("preview"); hideBanner("diff");
  applySheet(); render(); renderInspector(true); renderProposalBar();
  if(!silent) toast("Попередній перегляд закрито");
}

/* ---- пакети змін агентів у діалозі версій ---- */
async function loadChangesets(box){
  if(!SELF || !box) return;
  const pid = S.pid;
  let r; try{ r = await api("GET", `projects/${encodeURIComponent(pid)}/changesets?limit=30`); }catch(e){ box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  if(S.pid !== pid) return;
  const list = r.changesets || [];
  box.innerHTML = list.length ? list.map(c => `<div class="vitem"><div class="meta"><div class="nm">${esc(c.summary || "Зміни")}</div><div class="dt">${esc(c.name || "Агент")}${c.acceptedBy ? " · прийняв " + esc(c.acceptedBy.name) : ""} · ${fmtDate(c.at)}${c.reverted ? " · <b>відкочено</b> " + esc(c.reverted.name || "") : ""}</div></div>
    ${c.revertible && !S.ro ? `<button class="btn" data-csr="${esc(c.id)}">Відкотити</button>` : ""}</div>`).join("") : `<p class="hint">Агенти ще нічого не змінювали. Підключення агентів — Налаштування → «Для агентів».</p>`;
  $$("[data-csr]", box).forEach(b => b.addEventListener("click", async () => {
    if(!b.dataset.armed){ b.dataset.armed = "1"; b.textContent = "Точно відкотити?"; b.classList.add("danger"); return; }
    const go = async force => {
      try{ const x = await api("POST", `projects/${encodeURIComponent(pid)}/changesets/${encodeURIComponent(b.dataset.csr)}/revert`, force ? {force:true} : {}); toast(`Відкочено: ${plural(x.ops, "зміна", "зміни", "змін")}`); loadChangesets(box); }
      catch(e){ if(e.status === 409 && !force && /force/.test(e.serverMessage || "") && confirm((e.serverMessage || "") .replace(/: повторіть.*$/, "") + ".\n\nВідкотити все одно?")) return go(true); toast(e.message); loadChangesets(box); }
    };
    go(false);
  }));
}

/* ---- підключення агентів: MCP і вебхуки (Налаштування → «Для агентів») ---- */
function mcpSetupHTML(){
  // адреса студії без завершального «/» (у WikiRazom вона під /studio, MCP — /studio/mcp)
  const u = location.origin + location.pathname.replace(/\/+$/, ""), tok = "<ТОКЕН>";
  const code = {
    cc: `claude mcp add --transport http studio ${u}/mcp --header "Authorization: Bearer ${tok}"`,
    json: JSON.stringify({mcpServers:{studio:{type:"http", url:u + "/mcp", headers:{Authorization:"Bearer " + tok}}}}, null, 2),
    stdio: JSON.stringify({mcpServers:{studio:{command:"node", args:["/шлях/до/mcp-stdio.js"], env:{STUDIO_URL:u, STUDIO_TOKEN:tok}}}}, null, 2)
  };
  return {code, html:`<h3>Підключити агента (MCP)</h3>
    <p class="hint">Агенти з підтримкою MCP (Claude Code, Claude Desktop, Cursor та інші) отримують інструменти: прочитати схему, змінити її змістовними діями або текстом, перевірити якість, коментувати, погоджувати зміни через пропозиції й відкочувати свої пакети змін. Токен створює адміністратор у WikiRazom (Адміністрування → Агенти).</p>
    <div class="kv"><span>Адреса MCP</span><b class="mono">${esc(u)}/mcp</b></div>
    <div class="lbl">Claude Code</div><pre class="pre">${esc(code.cc)}</pre>
    <div class="lbl">Клієнти з HTTP (Cursor, VS Code, Claude Desktop з віддаленими серверами)</div><pre class="pre">${esc(code.json)}</pre>
    <div class="lbl">Клієнти лише з stdio</div><p class="hint">Завантажте <a href="api/mcp-stdio.js" download="mcp-stdio.js">mcp-stdio.js</a> (потрібен Node.js 18+) і вкажіть у налаштуваннях клієнта:</p><pre class="pre">${esc(code.stdio)}</pre>`};
}
async function webhooksPane(box){
  let r; try{ r = await api("GET", "admin/webhooks"); }catch(e){ box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  const EVN = {diagram:"Схема", comment:"Коментарі", proposal:"Пропозиції", changeset:"Пакети змін", project:"Проєкт"};
  box.innerHTML = `<h3>Вебхуки</h3><p class="hint">Сервер сам надсилає POST на вашу адресу, коли змінюється схема, з'являється коментар чи пропозиція. Так агент реагує без опитування. Кожен запит підписано: <code>X-Studio-Signature: sha256=HMAC(секрет, тіло)</code>.</p>
    ${r.webhooks.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Адреса</th><th>Події</th><th>Остання доставка</th><th></th></tr></thead><tbody>${r.webhooks.map(h => `<tr><td class="mono" style="word-break:break-all">${esc(h.url)}</td><td>${h.events.map(e => esc(EVN[e] || e)).join(", ")}${h.projects ? `<br><span class="hint">${plural(h.projects.length, "проєкт", "проєкти", "проєктів")}</span>` : ""}</td><td>${h.last ? (h.last.ok ? `<span style="color:var(--accent)">✓ ${esc(ago(h.last.at))}</span>` : `<span class="danger-t">✕ ${esc(h.last.error || "")}</span>`) : "—"}</td><td class="tr"><button class="btn" data-wht="${esc(h.id)}">Перевірити</button> <button class="btn ghost danger" data-whd="${esc(h.id)}">Видалити</button></td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="form"><input class="fld" id="whUrl" placeholder="https://agent.example.com/studio-hook">
    <div class="chips">${r.events.map(e => `<label class="chk"><input type="checkbox" value="${e}" ${["diagram", "comment", "proposal"].includes(e) ? "checked" : ""}> ${esc(EVN[e] || e)}</label>`).join("")}</div>
    <div class="row-btns"><button class="btn primary" id="whAdd">Додати вебхук</button></div><p class="hint" id="whMsg"></p></div>`;
  $("#whAdd", box).addEventListener("click", async () => {
    try{
      const x = await api("POST", "admin/webhooks", {url:$("#whUrl", box).value.trim(), events:$$(".chips input:checked", box).map(i => i.value)});
      await webhooksPane(box);
      $("#whMsg", box).innerHTML = `Секрет для перевірки підпису (показується один раз): <code>${esc(x.secret)}</code>`;
    }catch(e){ $("#whMsg", box).textContent = e.message; }
  });
  $$("[data-wht]", box).forEach(b => b.addEventListener("click", async () => { try{ const x = await api("POST", `admin/webhooks/${b.dataset.wht}/test`, {}); toast(x.ok ? "Доставлено" : "Не доставлено: " + x.error); }catch(e){ toast(e.message); } webhooksPane(box); }));
  $$("[data-whd]", box).forEach(b => b.addEventListener("click", async () => { if(!confirm("Видалити вебхук?")) return; try{ await api("DELETE", `admin/webhooks/${b.dataset.whd}`); }catch(e){ toast(e.message); } webhooksPane(box); }));
}

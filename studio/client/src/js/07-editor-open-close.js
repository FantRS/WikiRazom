/* ===================== editor: open/close ===================== */
const svg = $("#svg"), vp = $("#vp"), gZ = $("#gZ"), gE = $("#gE"), gN = $("#gN"), gL = $("#gL"), gO = $("#gO");
/* стан одного відкритого проєкту: closeProject повертає S до цих значень (нічого не «перетікає» з попереднього проєкту) */
function projectState(){
  return {
    pid:null, loaded:{n:false, e:false}, fitted:false, missing:false, unsubs:[], nroom:null,
    nodes:new Map(), edges:new Map(), allNodes:new Map(), allEdges:new Map(), sheet:"", versions:[], comments:new Map(), ccount:new Map(), votes:new Map(), log:[], logMeta:null,
    files:new Map(), fdata:new Map(), fcount:new Map(), filesLoaded:false, gcDone:null,
    sel:new Set(), selEdge:null, hover:null, hoverQa:null, dropHL:null, editing:null, undo:[], redo:[], drag:null, anim:null, layoutBusy:false, nums:null, rcount:null,
    diff:null, preview:null, proposals:[], focusSet:null, focusFrom:null, filter:null, showAllQ:false, showAllT:false, showAllC:false,
    vOpen:false, vKey:null, vIssues:null, present:null, presentId:null, presentDim:null,
    peers:[], following:null, followPeer:null, followOffer:null, dismissFollow:null, lastFollow:null, summon:false, dismissSummon:null, lastPeerView:null
  };
}
function closeProject(){
  flushEdits();
  endTour(); if(S.present) stopPresent(); if(S.preview) stopPreview(true);
  document.body.classList.remove("missing");
  S.unsubs.forEach(u => { try{ u(); }catch(e){ /* відписка вже недійсна */ } }); for(const c of [...SNAP_H.keys()]) if(c !== "projects"){ SNAP_H.delete(c); SNAP_LAST.delete(c); }
  if(S.nroom){ try{ S.nroom.leave(); }catch(e){ /* кімнату вже закрито */ } }
  flushMeta(); flushLog(); // журнал записуємо, поки ще відомий стан журналу цього проєкту
  if(S.vOpen) closeValidate();
  Object.assign(S, projectState()); ftbHTML = "";
  if(SELF) renderProposalBar(); hideBanner(); updateFilterBtn();
  // кеші геометрії, тексту й готового SVG закритого проєкту більше не знадобляться: інакше пам'ять росте з кожним відкритим проєктом
  pmemo.clear(); wcache.clear(); rcache.clear(); htmlMemo.n.clear(); htmlMemo.e.clear(); obsGrid = null; sortedMemo = {key:null, ids:null, arr:null}; numKey = null;
  SC.n.clear(); SC.e.clear(); SC.z.clear(); SC.l.clear(); SC.shifted = null; SC.last = new Map(); SC.region = null; SC.key = ""; gZ.textContent = gN.textContent = gE.textContent = gL.textContent = gO.textContent = "";
}
function openProject(pid){
  if(S.pid === pid && !$("#editor").hidden) return;
  hideToast(); closeProject();
  S.pid = pid;
  $("#home").hidden = true; $("#editor").hidden = false;
  ensureSheetValid(); renderCrumbs(); renderSheets(); renderInspector(); render();
  const base = `projects/${pid}`;
  const onErr = e => { if(e && e.code === "revoked") setReadOnly(true); };
  // обробники знімків запам'ятовуємо (SNAP_H): після відхиленого запису колекцію перечитують і передають їм же
  const sub = (c, h, err) => S.unsubs.push(col(base + "/" + c).onSnapshot(snapHandler(base + "/" + c, h), err));
  sub("nodes", raf1((sn, ops) => {
    if(S.pid !== pid) return;
    // незмінений документ сховище віддає тим самим об'єктом: беремо готовий блок із кешу, рендер перемальовує лише змінене
    const m = pendingOverlay(base + "/nodes", new Map(sn.docs.map(d => [d.id, cleanCached(nodeCache, d.data(), cleanNode)])), x => cleanCached(nodeCache, x, cleanNode), ops);
    S.allNodes = m; applySheet(); bumpVer(); S.loaded.n = true; pruneSel(); afterLoad(); gcFiles();
  }), onErr);
  sub("edges", raf1((sn, ops) => {
    if(S.pid !== pid) return;
    S.allEdges = pendingOverlay(base + "/edges", new Map(sn.docs.map(d => [d.id, cleanCached(edgeCache, d.data(), cleanEdge)])), x => cleanCached(edgeCache, x, cleanEdge), ops); applySheet(); S.loaded.e = true; pruneSel(); afterLoad();
  }), onErr);
  S.unsubs.push(col(base + "/versions").onSnapshot(sn => { if(S.pid !== pid) return; const had = new Map((S.versions || []).filter(v => v._data).map(v => [v.id, v._data])); S.versions = sn.docs.map(d => ({id:d.id, ...d.data(), ...(had.has(d.id) ? {_data:had.get(d.id)} : {})})); }, () => {}));
  S.unsubs.push(col(base + "/votes").onSnapshot(sn => { if(S.pid !== pid) return; S.votes = new Map(sn.docs.map(d => [d.id, {...d.data()}])); render(); }, () => {}));
  // журнал: окремі записи log (старий формат) + один документ logring/ring (claude.ai) — див. flattenLog
  const lg = {legacy:null, ring:undefined}, logUpd = () => { if(S.pid !== pid || lg.legacy === null || lg.ring === undefined) return; S.log = flattenLog(lg.legacy, lg.ring); S.logMeta = {pid, ring:!!lg.ring, legacy:lg.legacy.map(l => l.id)}; };
  S.unsubs.push(col(base + "/log").onSnapshot(sn => { lg.legacy = sn.docs.map(d => ({id:d.id, ...d.data()})); logUpd(); }, () => { lg.legacy = []; logUpd(); }));
  S.unsubs.push(col(base + "/logring").onSnapshot(sn => { const r = sn.docs.find(d => d.id === "ring"); lg.ring = r ? r.data() : null; logUpd(); }, () => { lg.ring = null; logUpd(); }));
  sub("files", sn => { if(S.pid !== pid) return; S.files = new Map(sn.docs.map(d => [d.id, {...d.data()}])); S.filesLoaded = true; recountFiles(); render(); if(S.sel.size === 1) renderFilesList([...S.sel][0]); gcFiles(); }, () => {});
  sub("comments", sn => { if(S.pid !== pid) return; S.comments = new Map(sn.docs.map(d => [d.id, {...d.data()}])); render(); renderComments(); }, () => {});
  if(SELF) watchProposals(pid);
  joinRoom(pid);
}
/* знімки, що приходять частіше за кадри (масова зміна, віддалене перетягування), обробляються раз на кадр — лише останній.
   Запасний таймер — для фонових вкладок, де кадрів немає; відписка (S.unsubs) скасовує відкладений знімок */
function raf1(f){
  let last = null, r = 0, t = 0;
  // накладаються записи, що були в черзі, коли знімок прийшов, і ті, що з'явилися відтоді (правки, зроблені вже після нього)
  // і ті, що стали в чергу вже після знімка та встигли завершитися до його обробки (doneSince)
  const run = () => { cancelAnimationFrame(r); clearTimeout(t); r = t = 0; const x = last; last = null; if(!x) return; const had = new Set(x[1]); f(x[0], x[1].concat(doneSince(x[2]).filter(o => !had.has(o)), queueOps().filter(o => !had.has(o)))); };
  S.unsubs.push(() => { last = null; cancelAnimationFrame(r); clearTimeout(t); r = t = 0; });
  return sn => { last = [sn, queueOps(), seqId]; if(!r){ r = requestAnimationFrame(run); t = setTimeout(run, 100); } };
}
const nodeCache = new WeakMap(), edgeCache = new WeakMap();
function cleanCached(cache, raw, clean){ if(!raw || typeof raw !== "object") return clean({...raw}); let v = cache.get(raw); if(!v){ v = clean({...raw}); cache.set(raw, v); } return v; }
function savedView(pid){ try{ return JSON.parse(localStorage.getItem("studio-view-" + pid) || "null"); }catch(e){ return null; } }
function rememberView(){ if(!S.pid || !S.fitted) return; clearTimeout(rememberView.t); const pid = S.pid, v = {...S.view}; rememberView.t = setTimeout(() => { try{ localStorage.setItem("studio-view-" + pid, JSON.stringify(v)); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } }, 400); }
function focusPending(){ const nid = S.pendingNode; if(!nid) return; S.pendingNode = null; const raw = S.allNodes.get(nid); if(raw && (raw.sheet || "") !== (S.sheet || "")) switchSheet(raw.sheet || ""); if(S.nodes.has(nid)){ S.fitted = true; selectOnly([nid]); centerOn(nid); } else toast("Блок за посиланням не знайдено: можливо, його видалили"); }
function blockLink(nid){ return (SELF ? location.href.split("#")[0] : ARTIFACT_URL) + "#p-" + S.pid + (nid ? "~" + nid : ""); }
function afterLoad(){
  if(!S.loaded.n || !S.loaded.e) return;
  if(S.pendingNode){ const sv0 = savedView(S.pid); if(!S.fitted){ S.fitted = true; if(sv0) S.view = sv0; else if(S.nodes.size) fit(true, null, true); } focusPending(); }
  const sv = !S.fitted && savedView(S.pid);
  if(sv && S.nodes.size){ S.fitted = true; S.view = sv; }
  if(!S.fitted){ S.fitted = true; if(S.nodes.size) fit(true, null, true); else { const r = svg.getBoundingClientRect(); S.view = {x:r.width/2 - 300, y:r.height/2 - 200, k:1}; } }
  render(); renderInspector(); // панель перебудовується лише тоді, коли змінився її предмет (див. inspKey)
  if(!WIKI && !S.ro && !S.tourTried && !matchMedia("(max-width:860px)").matches){ S.tourTried = true; setTimeout(() => startTour(false), 600); }
}
function pruneSel(){
  for(const id of [...S.sel]) if(!S.nodes.has(id)) S.sel.delete(id);
  if(S.selEdge && !S.edges.has(S.selEdge)) S.selEdge = null;
}
function renderCrumbs(){
  const p = proj(); const c = $("#eCrumbs");
  if(!p){ c.innerHTML = S.projLoaded ? `<span class="hint">Проєкт не знайдено</span>` : ""; if(S.projLoaded && S.pid && !S.projects.has(S.pid)) notFound(); return; }
  const chain = []; let cur = p.parent, guard = 0;
  while(cur && S.projects.has(cur) && guard++ < 6){ chain.unshift([cur, S.projects.get(cur)]); cur = S.projects.get(cur).parent; }
  const active = document.activeElement && document.activeElement.id === "pName";
  if(active) return;
  c.innerHTML = `<button class="crumb hide-sm" data-go="">${WIKI ? "Схеми" : "Проєкти"}</button><span class="sep hide-sm">/</span>` +
    chain.map(([id,pp]) => `<button class="crumb" data-go="${esc(id)}">${esc(pp.name)}</button><span class="sep">/</span>`).join("") +
    `<input class="pname fld" id="pName" value="${esc(p.name)}" aria-label="Назва проєкту" ${S.ro ? "readonly" : ""} size="${Math.max(6, Math.min(34, (p.name || "").length + 1))}">`;
  $$("[data-go]", c).forEach(b => b.addEventListener("click", () => go(b.dataset.go || null)));
  const pn = $("#pName");
  pn.addEventListener("input", () => { pn.size = Math.max(6, Math.min(34, pn.value.length + 1)); });
  pn.addEventListener("keydown", e => { e.stopPropagation(); if(e.key === "Escape"){ pn.value = (proj() && proj().name) || ""; pn.blur(); } else if(e.key === "Enter") pn.blur(); });
  pn.addEventListener("blur", () => { const v = pn.value.trim(); if(v && v !== proj()?.name) updateProject(S.pid, {name:v}); else renderCrumbs(); });
}
function notFound(){
  // проєкт видалили (або посилання хибне): лише перегляд, без палітри — інакше створені блоки стали б «сиротами»
  S.missing = true; document.body.classList.add("missing"); if(S.editing) finishEdit(true);
  const e = $("#cvEmpty"); e.hidden = false;
  e.firstElementChild.innerHTML = `<strong>Проєкт не знайдено</strong>Можливо, його видалили. <br><br><button class="btn" id="nfBack" style="pointer-events:auto">${ic("back","sm")}До проєктів</button>`;
  $("#nfBack").addEventListener("click", () => go(null));
}

/* ===================== history & compare ===================== */
let logBuf = null;
function logChange(rec){
  if(!S.pid) return; const pid = S.pid;
  if(!logBuf || logBuf.pid !== pid) logBuf = {pid, add:0, del:0, mod:0, at:Date.now()};
  for(const r of rec){ if(r.k !== "n") continue; if(!r.before && r.after) logBuf.add++; else if(r.before && !r.after) logBuf.del++; else logBuf.mod++; }
  clearTimeout(logChange.t); logChange.t = setTimeout(flushLog, 12000);
}
function flushLog(){
  clearTimeout(logChange.t); const b = logBuf; logBuf = null; if(!b || !(b.add || b.del || b.mod) || !S.projects.has(b.pid)) return;
  const id = uid("l"), d = {by:S.me || null, at:Date.now(), add:b.add, del:b.del, mod:b.mod}, here = S.pid === b.pid;
  if(here) (S.log = S.log || []).push({id, ...d});
  if(!SELF){ writeLogRing(b.pid, id, d, here); return; }
  enqueueOp({op:"set", col:`projects/${b.pid}/log`, id, data:d});
  // історія — останні 120 записів: старіші видаляються, щоб журнал не з'їв ліміт сховища
  // (лише окремі записи log: журнал, перенесений із claude.ai одним документом logring, тут не підрізається)
  const M = here && S.logMeta && S.logMeta.pid === b.pid ? new Set(S.logMeta.legacy) : null, own = here ? S.log.filter(l => !M || M.has(l.id) || l.id === id) : [];
  if(own.length > 150){ const old = own.sort((x, y) => (x.at || 0) - (y.at || 0)).slice(0, own.length - 120); const gone = new Set(old.map(l => l.id)); S.log = S.log.filter(l => !gone.has(l.id)); for(const l of old) enqueueOp({op:"delete", col:`projects/${b.pid}/log`, id:l.id}); }
}
window.addEventListener("pagehide", flushLog);
/* claude.ai: журнал — один документ logring/ring {e:{id:запис}} замість документа на кожен запис (ліміт — 5000 документів на все).
   Окрема колекція, а не log: старі вкладки (ще з попередньою версією студії) показують кожен документ log як запис історії.
   Окремі записи log (старі дані й старі вкладки, які й далі їх пишуть) читаються разом із ring і зливаються в нього при наступному записі.
   Лишаються записи за 7 днів або 30 найновіших, але не більше 200 */
function flattenLog(legacy, ring){
  const out = new Map();
  for(const [id, v] of Object.entries((ring && ring.e) || {})) if(v && typeof v === "object") out.set(id, {id, ...v});
  for(const l of legacy) if(!out.has(l.id)) out.set(l.id, l);
  return [...out.values()].filter(l => typeof l.at === "number");
}
function logTrim(all){
  const now = Date.now(), byAge = all.slice().sort((a, b) => (b.at || 0) - (a.at || 0)), gone = new Set();
  byAge.forEach((l, i) => { if(i >= 200 || (i >= 30 && now - (l.at || 0) > 7 * 864e5)) gone.add(l.id); });
  return gone;
}
function writeLogRing(pid, id, d, here){
  const M = here && S.logMeta && S.logMeta.pid === pid ? S.logMeta : null, c = `projects/${pid}/log`, rc = `projects/${pid}/logring`, key = rc + "/ring";
  if(!M){ enqueueOp({op:"set", col:c, id, data:d}); return; } // стан журналу ще не завантажено: окремий запис (його згорне наступний запис)
  const all = S.log, gone = logTrim(all), legacy = new Set(M.legacy), e = {};
  for(const l of all) if(!gone.has(l.id) && (l.id === id || legacy.has(l.id) || !M.ring)){ const v = {...l}; delete v.id; e[l.id] = v; }
  if(M.ring){ for(const g of gone) if(!legacy.has(g)) e[g] = {__delete__:true}; enqueueOp({op:"update", col:rc, id:"ring", data:{e}}, key); }
  else enqueueOp({op:"set", col:rc, id:"ring", data:{e}}, key);
  for(const g of legacy) enqueueOp({op:"delete", col:c, id:g}, key); // ті самі записи вже в ring: ключ спільний, тож видалення — після запису ring
  M.ring = true; M.legacy = []; S.log = all.filter(l => !gone.has(l.id));
}
function historyHTML(){
  const L = (S.log || []).slice().sort((a,b) => b.at - a.at).slice(0, 30);
  if(!L.length) return `<p class="hint">Змін ще не зафіксовано. Історія ведеться з моменту цього оновлення.</p>`;
  return L.map(l => { const parts = [l.add ? "додано " + l.add : "", l.mod ? "змінено " + l.mod : "", l.del ? "видалено " + l.del : ""].filter(Boolean).join(", ");
    return `<div class="cm">${avatarHTML(l.by)}<div class="cm-b"><div class="cm-h"><b>${esc(whoName(l.by))}</b><span>${esc(fmtDate(l.at))}</span></div><div class="cm-t">${esc(parts)} ${l.add + l.mod + l.del === 1 ? "блок" : "блоків"}</div></div></div>`; }).join("");
}
function startDiff(v){
  const old = Object.fromEntries(Object.entries(v.nodes || {}).filter(([, o]) => (o.sheet || "") === (S.sheet || ""))); const added = new Set(), changed = new Set(), removed = [];
  for(const [id, n] of S.nodes){ const o = old[id]; if(!o) added.add(id); else if(o.text !== n.text || o.type !== n.type || o.who !== n.who || o.status !== n.status || Math.abs(o.x - n.x) > 1 || Math.abs(o.y - n.y) > 1) changed.add(id); }
  for(const [id, o] of Object.entries(old)) if(!S.nodes.has(id)) removed.push(o);
  S.diff = {added, changed, removed, name:v.name}; render(); showBanner(`<span class="bn-h">Порівняння з «${esc(v.name)}»</span>${diffChips(added.size, changed.size, removed.length)}`, "Закрити порівняння", () => { S.diff = null; render(); });
}
/* лічильники змін: лише ненульові; усе нуль — «без змін» */
const diffChips = (a, c, d) => `<span class="bn-chips">${[a && `<span class="chip add">+${a} додано</span>`, c && `<span class="chip mod">${c} змінено</span>`, d && `<span class="chip del">−${d} видалено</span>`].filter(Boolean).join("") || `<span class="chip">без змін</span>`}</span>`;
function diffOverlay(u){
  const D = S.diff; if(!D) return ""; let o = "";
  const ring = (n, col, dash) => `<rect x="${n.x - 6*u}" y="${n.y - 6*u}" width="${n.w + 12*u}" height="${n.h + 12*u}" rx="${10*u}" fill="none" stroke="${col}" stroke-width="${3*u}" ${dash === "short" ? `stroke-dasharray="${3*u} ${3*u}"` : dash ? `stroke-dasharray="${6*u} ${5*u}"` : ""} pointer-events="none"/>`;
  // не лише колір: додані — суцільна рамка з позначкою «+», змінені — пунктирна (3 3), видалені — довгий пунктир і закреслений текст
  for(const id of D.added){ const n = P(id); if(n) o += ring(n, "var(--k-green-s)") + `<g pointer-events="none"><circle cx="${n.x - 6*u}" cy="${n.y - 6*u}" r="${9*u}" fill="var(--k-green-s)"/><text x="${n.x - 6*u}" y="${n.y - 2*u}" font-family='${FONT}' font-size="${13*u}" font-weight="700" fill="var(--surface)" text-anchor="middle">+</text></g>`; }
  for(const id of D.changed){ const n = P(id); if(n) o += ring(n, "var(--k-amber-s)", "short"); }
  for(const n of D.removed) o += `<g pointer-events="none" opacity=".75">${ring(n, "var(--k-red-s)", true)}<text x="${n.x + n.w/2}" y="${n.y + n.h/2 + 5}" font-family='${FONT}' font-size="13" font-weight="600" fill="var(--k-red-s)" text-anchor="middle" text-decoration="line-through">${esc(firstLine(n.text).slice(0, 34))}</text></g>`;
  return o;
}
/* Банери режимів (перегляд пропозиції, презентація, стеження, порівняння) — стек: видно найважливіший, решта чекає.
   Коли презентація закінчується, банер порівняння повертається, а не зникає разом із нею. */
const BAN = new Map(), BAN_ORDER = ["quota", "preview", "present", "follow", "fview", "diff", "filter"];
function setBanner(kind, html, btns){ BAN.set(kind, {html, btns:btns || []}); drawBanner(); }
function showBanner(html, btn, onClose){ setBanner("diff", html, btn ? [{label:btn, act:() => { hideBanner("diff"); onClose && onClose(); }}] : []); }
function hideBanner(kind){ if(kind && !BAN.has(kind)) return; if(kind) BAN.delete(kind); else BAN.clear(); drawBanner(); }
function drawBanner(){
  let b = $("#banner");
  const kind = BAN_ORDER.find(k => BAN.has(k));
  if(!kind){ if(b){ b.hidden = true; b.dataset.kind = ""; } return; }
  // текст — у власній живій області (role=status лише на ньому): кнопки не зачитуються щоразу; кнопки перебудовуються, лише коли змінилися, а фокус на них лишається
  if(!b){ b = document.createElement("div"); b.id = "banner"; b.className = "ftb banner-bar"; b.innerHTML = `<span class="bn-t" role="status" aria-atomic="true"></span><span class="bn-acts"></span>`; $("#stage").appendChild(b); }
  const x = BAN.get(kind), t = $(".bn-t", b), acts = $(".bn-acts", b);
  b.dataset.kind = kind;
  if(t.dataset.h !== x.html){ t.innerHTML = x.html; t.dataset.h = x.html; }
  const ah = x.btns.map((bt, i) => `<button class="${bt.cls || "btn"}" data-bn="${i}"${bt.id ? ` id="${bt.id}"` : ""}${bt.aria ? ` aria-label="${esc(bt.aria)}"` : ""}${bt.tip ? ` data-tip="${esc(bt.tip)}" data-tip-pos="top"` : ""}>${bt.html || esc(bt.label)}</button>`).join("");
  if(acts.dataset.h !== ah){ const fk = focusKey(acts); acts.innerHTML = ah; acts.dataset.h = ah; tipNames(acts); restoreFocus(acts, fk); }
  acts.hidden = !x.btns.length;
  $$("[data-bn]", acts).forEach(el => el.onclick = () => x.btns[+el.dataset.bn].act());
  b.hidden = false;
}

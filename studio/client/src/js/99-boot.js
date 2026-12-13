/* ===================== boot ===================== */
if(!document.documentElement.lang) document.documentElement.lang = "uk";
/* необроблені помилки: останні 100 — у __studio.errors (діагностика й тести), користувачеві — не частіше одного сповіщення на хвилину */
const ERRORS = [];
function captureError(kind, err){
  const msg = String((err && err.message) || err || "");
  if(/ResizeObserver loop/.test(msg)) return; // нешкідливе попередження браузера
  ERRORS.push({at:Date.now(), kind, message:msg.slice(0, 500), stack:String((err && err.stack) || "").slice(0, 2000)}); if(ERRORS.length > 100) ERRORS.splice(0, ERRORS.length - 100);
  const t = Date.now(); if(t - (captureError.last || 0) < 60000) return; captureError.last = t;
  try{ toast("Сталася помилка — оновіть сторінку, якщо щось не працює"); }catch(e){ /* сповіщення недоступне — помилка лишається в __studio.errors */ }
}
window.addEventListener("error", ev => captureError("error", ev.error || ev.message));
window.addEventListener("unhandledrejection", ev => captureError("rejection", ev.reason));
renderPalette(); renderDock(); setSaveState();
/* назви кнопок-іконок (tipNames): один спостерігач на панелі інтерфейсу (полотно не спостерігається — воно перемальовується щокадру) */
tipNames();
if(typeof MutationObserver !== "undefined"){
  const tipMO = new MutationObserver(recs => { const set = new Set(); for(const r of recs){ if(r.type === "attributes") set.add(r.target); else for(const n of r.addedNodes) if(n.nodeType === 1) set.add(n); } for(const n of set) if(n.isConnected) tipNames(n); });
  for(const sel of ["#home", "#editor > .top", "#pal", "#dock", "#ftb", "#insp", "#sheets", "#modal", "#menu"]){ const el = $(sel); if(el) tipMO.observe(el, {childList:true, subtree:true, attributes:true, attributeFilter:["data-tip"]}); }
}
const hot = window.claude && window.claude.hot;
if(hot && hot.snapshot) hot.snapshot(() => ({view:S.view, pid:S.pid}));
/* сторінка проєктів після знімка: не частіше ніж раз на 300 мс і в кадрі анімації (кожна віддалена зміна інакше перебудовувала б сітку) */
function homeSoon(){ if(homeSoon.t) return; homeSoon.t = setTimeout(() => requestAnimationFrame(() => { homeSoon.t = 0; homeSoon.last = Date.now(); renderHome(); }), Math.max(0, (homeSoon.last || 0) + 300 - Date.now())); }
function subscribeProjects(){
  col("templates").onSnapshot(sn => { S.templates = sn.docs.map(d => ({id:d.id, ...d.data()})); }, () => {});
  const onProjects = sn => {
    // зміни проєктів, що ще в черзі (новий аркуш, роль, назва), накладаються: інакше сторінка «відскакує» назад
    S.projects = pendingOverlay("projects", new Map(sn.docs.map(d => [d.id, {...d.data()}])), x => ({...x})); S.projLoaded = true;
    homeSoon(); if(S.pid){ ensureSheetValid(); renderCrumbs(); renderSheets(); const cp = S.projects.get(S.pid); if(cp && cp.deletedAt && S.trashWarned !== S.pid){ S.trashWarned = S.pid; toast("Цей проєкт перемістили в кошик. Його можна відновити на сторінці проєктів"); } if(!S.projects.has(S.pid)) notFound(); else { if(S.missing){ S.missing = false; document.body.classList.remove("missing"); afterLoad(); } applySheet(); render(); } }
  };
  col("projects").onSnapshot(snapHandler("projects", onProjects), e => { if(e && e.code === "revoked") setReadOnly(true); });
}
function startApp(data){
  setSaveState(); subscribeProjects();
  if(data && data.view && data.pid){ S.fitted = true; }
  route();
  if(data && data.view && data.pid === S.pid){ S.view = data.view; S.fitted = true; }
  // модуль розкладки — у вільну хвилину після запуску, щоб упорядкування й імпорт не чекали на мережу
  (window.requestIdleCallback || setTimeout)(() => loadDagre().catch(() => {}));
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(() => { clearMeasureCaches(); render(); });
  // довантажена підмножина шрифту: перевимірюємо, лише якщо вона стосується тексту схеми, і не посеред перетягування
  const refont = () => { if(refont.t) return; if(S.drag){ refont.t = setTimeout(() => { refont.t = 0; refont(); }, 300); return; } clearMeasureCaches(); render(); };
  if(document.fonts && document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", ev => { if(fontAffects(ev.fontfaces)) refont(); });
}
/* claude.ai та локальний режим */
async function bootClaude(data){
  const c = window.claude;
  let d = null;
  if(c && c.use){ try{ d = await c.use("db"); }catch(e){ d = null; } }
  if(d){ DB = d; LIVE = true; } else { DB = makeLocalDb(); LIVE = false; }
  startApp(data);
  if(c && c.use){
    c.use("user").then(async u => { USER = u; if(!u){ restoreOutbox(); return; } try{ S.me = await u.id(); }catch(e){ /* користувач невідомий — працюємо анонімно */ } restoreOutbox(); try{ const can = await u.can("data.write"); if(can === false) setReadOnly(true); }catch(e){ /* права невідомі — лишаємо редагування */ } }).catch(() => { restoreOutbox(); });
    c.use("downloads").then(x => { DL = x; }).catch(() => {});
    c.use("room").then(r => { ROOM = r; if(r && S.pid && !S.nroom) joinRoom(S.pid); }).catch(() => {});
  }
}
window.__studio = {writeErrors:WRITE_ERRORS, errors:ERRORS, S, ST, ACTIONS, get DB(){ return DB; }, get pending(){ return pending; }, fn:{loadDagre, pendingOverlay, nodeAt, sortedNodes, thumbSVG, exportPNG, renderInspector, drawMini, commit, onWriteErr, replaceAll, nudge, flushEdits, recSheet, saveVersion, versionData, deleteVersion, flushLog, logChange, docBytes, renderNow, fit, autoLayout, clearMeasureCaches, sceneRegion, selectOnly, expandGroup, groupSel, ungroupSel, toggleLockSel, switchSheet, edgeGeom, openProcessTable, processRows, attachFiles, filesOf, nodeSVG, P, undo, redo, wrapRich, linesOf, parseDrawio, parseMiro, parseVisio, parseMermaid, insertImported, detectAndParse, unzip, buildProtocol, protocolMD, protocolDOCX, protocolPDF, zipStore, crc32, pdfFromJpegs, schemeCanvas, schemePages, exportSchemePDF, quickAdd, connect, backupData, importBackup, edgeLabelBox, toDrawio, layoutImported, nearestAttach, orthoPts, copySel, paste, tableCSV, cleanNode, saveRoles, rolesOf, saveSheets, sheetsOf, loadFileData, mergePatch, listPatch, deleteSel, put, purgeProject, enqueueOp, startPresent, stopPresent, numberNodes, toast, hideToast, toggleInsp, openHelp, startDiff, placeToolbar, addNodeAt, finishEdit, renderHome, openValidate, closeValidate, validateScheme, selectSimilar, patchSel, gotoNode, followLink, linkTarget, quickShape, openSearch, tplData, searchHits, checkPeerView, avatarMenu}};
if(SELF) bootServer();
else if(hot && hot.ready) hot.ready(bootClaude); else bootClaude(hot && hot.data || {});

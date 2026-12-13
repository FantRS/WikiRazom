/* ===================== store ===================== */
let DB = null, USER = null, ROOM = null, DL = null, LIVE = false;
const SELF = TARGET === "server";
/* студія відкрита з WikiRazom (з /api/health, задає bootServer): там схеми створює вікі у своїх просторах, тож створення в студії вимкнене */
let WIKI = false;
/* стан з'єднання з власним сервером (03b-server-adapter.server.js); у збірці claude.ai лишається незмінним */
const ST = {chain:Promise.resolve(), helloN:0, es:null, cid:null, ready:false, listeners:new Map(), waiters:[], room:null, me:null, dir:new Map(), health:null, authShown:false};
/* Межі сховища claude.ai (runtime contract 0.2.63): локальне сховище (03a-local-db.claude.js) їх перевіряє, перенесення — враховує */
const DB_LIMITS = {docBytes:256 * 1024, depth:32, docs:5000, subs:64};
const SEG_RE = /^(?!\.\.?$)[A-Za-z0-9_\-.~:@+]{1,200}$/;
const col = p => DB.collection(p);
/* ---- надійна черга записів ----
   Кожен запис — простий опис {op, col, id, data}. Черга зберігається в localStorage, тому зміни, зроблені без зв'язку або
   перед закриттям вкладки, дійдуть до сервера пізніше; для одного документа порядок записів зберігається. */
const OUTKEY = "studio-outbox-v2:";
const Q = [], inflightItems = new Set(), busyKeys = new Set();
let inflight = 0, pending = 0, offline = false, seqId = 0, unsaved = 0; // unsaved — відхилені сховищем записи, про які користувач ще не дізнався (claude.ai)
/* Ідентифікатор вкладки для черги в localStorage. «Дублювати вкладку» копіює sessionStorage, тому ідентифікатор
   беремо лише тоді, коли його не тримає жива вкладка (мітка «живий» оновлюється кожні 5 с і знімається при закритті) */
let TAB = "";
try{
  TAB = sessionStorage.getItem("studio-tab") || "";
  const live = TAB && +localStorage.getItem("studio-tab-live:" + TAB);
  if(!TAB || (live && Date.now() - live < 12000)){ TAB = Math.random().toString(36).slice(2, 10); sessionStorage.setItem("studio-tab", TAB); }
  const beat = () => { try{ localStorage.setItem("studio-tab-live:" + TAB, String(Date.now())); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } };
  beat(); setInterval(beat, 5000);
  addEventListener("pagehide", () => { try{ localStorage.removeItem("studio-tab-live:" + TAB); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } });
}catch(e){ TAB = Math.random().toString(36).slice(2, 10); }
/* Проєкти, остаточно видалені в цій вкладці: запізнілі записи в них не воскрешають документи (вони б назавжди займали ліміт сховища) */
const PURGED = new Set();
/* Остаточне видалення: прибираємо з черги ще не надіслані записи проєкту (крім видалень) і більше їх не приймаємо */
function dropQueued(pid){
  PURGED.add(pid); const re = new RegExp("^projects/" + pid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/");
  const keep = o => !o || o.op === "delete" || !re.test(o.col || "") ? o : null;
  for(let i = Q.length - 1; i >= 0; i--){ const it = Q[i]; if(!it.o) continue;
    const o = it.o.op === "batch" ? (x => x.length ? {...it.o, ops:x} : null)(it.o.ops.filter(keep)) : keep(it.o);
    if(o) it.o = o; else { Q.splice(i, 1); pending--; if(it.creates){ const n = (creating.get(it.creates) || 1) - 1; if(n > 0) creating.set(it.creates, n); else creating.delete(it.creates); } } }
  setSaveState(); persistOutbox();
}
const purgedCol = c => { const m = /^projects\/([^/]+)\//.exec(c || ""); return !!(m && PURGED.has(m[1])); };
function execOp(o){
  if(o.op === "batch"){ const ops = PURGED.size ? o.ops.filter(x => x.op === "delete" || !purgedCol(x.col)) : o.ops; if(!ops.length) return Promise.resolve(); return DB.batch ? DB.batch(ops) : ops.reduce((p, x) => p.then(() => execOp(x)), Promise.resolve()); }
  if(o.op !== "delete" && purgedCol(o.col)) return Promise.resolve();
  const r = col(o.col).doc(o.id);
  if(o.op === "delete") return r.delete();
  // update потребує наявного документа (claude.ai відповідає invalid_argument, сервер — not_found).
  // Документа немає — значить, його тим часом видалив хтось інший: зміну пропускаємо, а не воскрешаємо блок
  if(o.op === "update") return r.update(o.data).catch(e => {
    if(!e || (e.code !== "not_found" && e.code !== "invalid_argument")) throw e;
    // документ є — значить, update просто випередив його створення: повторюємо; немає — пропускаємо
    return r.get().then(sn => { if(sn && sn.exists) return r.update(o.data); if(!SELF) resyncCols(o); }); // на екрані лишився «фантом»: перечитуємо
  });
  return r.set(o.data);
}
let outT = 0;
/* Запис черги в localStorage: не частіше ніж раз на 250 мс, але й під час безперервного потоку записів (throttle, а не debounce) */
function persistOutbox(){ if(!outT) outT = setTimeout(writeOutbox, 250); }
const isFileData = o => o && o.op === "set" && /\/filedata$/.test(o.col || "");
function writeOutbox(){
  clearTimeout(outT); outT = 0;
  try{
    let items = [...inflightItems, ...Q].filter(it => it.o).map(it => ({o:it.o, key:it.key, at:it.at, u:it.u}));
    if(!items.length){ localStorage.removeItem(OUTKEY + TAB); return; }
    let s = JSON.stringify({t:Date.now(), items});
    if(s.length > 3.5e6){
      // завелика черга: зберігаємо всі зміни схеми, а вміст вкладень (найбільша частина) — ні; такі вкладення доведеться додати знову
      const big = new Set(items.filter(it => isFileData(it.o)).map(it => it.key));
      const names = items.filter(it => big.has(it.key) && it.o.op === "set" && /\/files$/.test(it.o.col || "")).map(it => (it.o.data && it.o.data.name) || "файл");
      items = items.filter(it => !big.has(it.key)); s = JSON.stringify({t:Date.now(), items});
      const warn = names.join("», «");
      if(warn && persistOutbox.warned !== warn){ persistOutbox.warned = warn; toast("Вкладення «" + warn + "» доведеться завантажити повторно, якщо закрити вкладку до збереження"); }
    }
    // і без вкладень не вміщається: стару копію прибираємо, щоб вона потім не перезаписала новіші правки
    if(s.length > 3.5e6){ localStorage.removeItem(OUTKEY + TAB); if(persistOutbox.warned !== 1){ persistOutbox.warned = 1; toast("Дуже багато змін чекає на відправку: не закривайте вкладку, доки не збережеться"); } return; }
    localStorage.setItem(OUTKEY + TAB, s);
  }catch(e){ /* сховище браузера переповнене або недоступне — черга лишається лише в пам'яті */ }
}
/* Відхилений запис (квота, розмір) лишає на екрані стан, якого немає в сховищі, а нового знімка сховище не надішле:
   перечитуємо зачеплені колекції й передаємо їх тим самим обробникам, що й підписки (SNAP_H: колекція → обробник знімка) */
const SNAP_H = new Map(), SNAP_LAST = new Map(), SNAP_GEN = new Map(), resyncQ = new Set();
/* Обробник знімка колекції з пам'яттю: останній знімок і лічильник знімків. Знімок, що прийшов, поки запис ще летів, показано
   з накладеним цим записом; коли запис завершився, той самий знімок показуємо ще раз уже без накладання — інакше документ,
   який тим часом видалив хтось інший (або сервер пропустив), лишився б на екрані «фантомом» */
function snapHandler(c, h){ const w = sn => { SNAP_LAST.set(c, sn); SNAP_GEN.set(c, (SNAP_GEN.get(c) || 0) + 1); h(sn); }; SNAP_H.set(c, w); return w; }
const opCols = o => !o ? [] : o.op === "batch" ? [...new Set(o.ops.map(x => x.col))] : o.col ? [o.col] : [];
/* Повтор — не одразу: знімок із самим цим записом (відлуння) зазвичай приходить слідом за відповіддю; показати раніше старий знімок
   без накладання означало б на мить прибрати щойно вставлені блоки (і зняти з них виділення). Тож повторюємо, лише якщо за 300 мс
   нового знімка колекції не було (новий знімок і так показано вже без накладання цього запису) */
const replayQ = new Map();
function replaySnaps(it){
  if(!it.g) return;
  for(const [c, g] of it.g) if(SNAP_GEN.get(c) !== g && SNAP_LAST.has(c)) replayQ.set(c, SNAP_GEN.get(c));
  if(!replayQ.size) return;
  clearTimeout(replaySnaps.t); replaySnaps.t = setTimeout(() => { const cs = [...replayQ]; replayQ.clear(); for(const [c, g] of cs){ const h = SNAP_H.get(c), sn = SNAP_LAST.get(c); if(h && sn && SNAP_GEN.get(c) === g) h(sn); } }, 300);
}
function resyncCols(o){
  if(!o) return;
  for(const x of o.op === "batch" ? o.ops : [o]) if(x && x.col && SNAP_H.has(x.col)) resyncQ.add(x.col);
  if(!resyncQ.size) return;
  clearTimeout(resyncCols.t); resyncCols.t = setTimeout(() => { const cs = [...resyncQ]; resyncQ.clear(); for(const c of cs) col(c).get().then(sn => { const h = SNAP_H.get(c); if(h) h(sn); }).catch(() => {}); }, 300);
}
/* Підхоплює чергу цієї вкладки (після перезавантаження) і черги вкладок, які закрилися, не встигнувши відправити */
function restoreOutbox(){
  let n = 0;
  try{
    for(let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i); if(!k || !k.startsWith(OUTKEY)) continue;
      const mine = k === OUTKEY + TAB;
      if(mine && restoreOutbox.t) continue; // власну чергу приймаємо лише при завантаженні: далі вона й так у пам'яті
      let j = null; try{ j = JSON.parse(localStorage.getItem(k)); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ }
      if(!j || !Array.isArray(j.items)){ localStorage.removeItem(k); continue; }
      // чужа черга переходить до нас лише тоді, коли та вкладка точно закрита: її мітка «живий» зникла або давно не оновлювалася
      // (фонові вкладки браузер пригальмовує до одного таймера на хвилину, тому поріг — 3 хвилини)
      const owner = k.slice(OUTKEY.length), ownerLive = +localStorage.getItem("studio-tab-live:" + owner);
      if(!mine && ownerLive && Date.now() - ownerLive < 180000) continue;
      const rest = [], PN = /^pnew\/([^/]+)/;
      // створення проєктів — першими (стабільно): інакше блоки нового проєкту випередили б сам проєкт
      const items = j.items.map((it, i) => [it, i]).sort((a, b) => (PN.test(b[0].key || "") - PN.test(a[0].key || "")) || a[1] - b[1]).map(x => x[0]);
      for(const it of items){
        if(!it || !it.o || Date.now() - (it.at || 0) > 14 * 864e5) continue;
        if((it.u || null) !== (S.me || null)){ rest.push(it); continue; } // чужі зміни лишаються до входу відповідного користувача
        const q = {id:++seqId, o:it.o, key:it.key, keys:null, tries:0, at:it.at || Date.now(), nb:0, u:it.u}, m = it.key && PN.exec(it.key);
        if(m){ q.creates = m[1]; creating.set(m[1], (creating.get(m[1]) || 0) + 1); }
        q.keys = opKeys(it.o, it.key); Q.push(q); pending++; n++;
      }
      if(rest.length) localStorage.setItem(k, JSON.stringify({items:rest})); else localStorage.removeItem(k);
    }
  }catch(e){ /* сховище браузера недоступне — відновлювати нічого */ }
  if(n){ setSaveState(); persistOutbox(); pump(); toast("Відновлено незбережені зміни: " + n + ". Надсилаю…"); }
  if(!restoreOutbox.t) restoreOutbox.t = setInterval(restoreOutbox, 60000); // черги вкладок, закритих пізніше
}
/* Знімок зі сховища ще не містить змін, які стоять у черзі: накладаємо їх, щоб щойно вставлені блоки
   не зникали на мить (і не випадали з виділення), поки черга не дійде до них */
/* результат накладання update-запису запам'ятовується на сам запис: поки базовий документ той самий, повертається той самий об'єкт
   (без повторного злиття й без нових об'єктів, які зводили б нанівець кеші рендера) */
const OVM = new WeakMap();
/* записи черги на цю мить (ті, що летять, і ті, що чекають): знімок, оброблений пізніше (раз на кадр), накладається з тими записами,
   які були в черзі, коли він прийшов, — інакше запис, що встиг завершитися, зник би з екрана до приходу знімка з ним */
const queueOps = () => { const a = []; for(const it of inflightItems) a.push(it.o); for(const it of Q) a.push(it.o); return a; };
/* записи, що вже завершилися (номер у черзі, запис, час): знімок, що прийшов раніше, ніж такий запис став у чергу, а оброблений уже після
   його завершення (раз на кадр), ще не містить його — накладаємо, інакше щойно створений блок зник би до відлуння (і випав би з виділення) */
const doneOps = [];
const doneSince = id => { const a = []; for(const d of doneOps) if(d[0] > id) a.push(d[1]); return a; };
function pendingOverlay(c, map, clean, ops){
  const apply = o => {
    if(!o) return;
    if(o.op === "batch"){ for(const x of o.ops) apply(x); return; }
    if(o.col !== c) return;
    if(o.op === "delete") map.delete(o.id);
    else if(o.op === "set") map.set(o.id, clean(o.data));
    else if(o.op === "update" && map.has(o.id)){ const b = map.get(o.id), m = OVM.get(o); if(m && m.b === b) map.set(o.id, m.v); else { const v = clean(mergePatch(b, o.data)); OVM.set(o, {b, v}); map.set(o.id, v); } }
  };
  if(ops) for(const o of ops) apply(o);
  else { for(const it of inflightItems) apply(it.o); for(const it of Q) apply(it.o); }
  return map;
}
/* Ключі черги: кожен документ, якого торкається запис. Записи з хоча б одним спільним ключем виконуються строго в порядку
   створення — навіть якщо один із них пакет, а інший одиночна правка того самого блока */
const creating = new Map(); // pid -> скільки записів створення проєкту ще в черзі: решта записів у цей проєкт чекає на них
function opKeys(o, key){
  const ks = new Set();
  if(key) ks.add(key);
  const m0 = key && /^pnew\/([^/]+)/.exec(key); if(m0) ks.add("pnew/" + m0[1]);
  const add = x => {
    ks.add(x.col + "/" + x.id);
    const m = /^projects\/([^/]+)\/(nodes|edges)$/.exec(x.col);
    // стрілка чекає, доки збережуться її кінці (інакше сервер побачив би стрілку до ще не створеного блока)
    if(m && m[2] === "edges" && x.data){ if(x.data.from && typeof x.data.from === "string") ks.add(`projects/${m[1]}/nodes/${x.data.from}`); if(x.data.to && typeof x.data.to === "string") ks.add(`projects/${m[1]}/nodes/${x.data.to}`); }
    const pid = x.col === "projects" ? x.id : (/^projects\/([^/]+)/.exec(x.col) || [])[1];
    if(pid && creating.has(pid)) ks.add("pnew/" + pid);
  };
  if(o && o.op === "batch") o.ops.forEach(add); else if(o && o.col) add(o);
  return [...ks];
}
function enqueueOp(o, key, cb){
  const it = {id:++seqId, o, key:key || (o.col ? o.col + "/" + o.id : null), keys:opKeys(o, key), tries:0, at:Date.now(), nb:0, u:S.me || null, cb};
  const m = key && /^pnew\/([^/]+)/.exec(key); if(m){ it.creates = m[1]; creating.set(m[1], (creating.get(m[1]) || 0) + 1); }
  Q.push(it); pending++; setSaveState(); persistOutbox(); pump();
}
function wakeQueue(){ for(const it of Q) it.nb = 0; pump(); }
function pump(){
  const t = Date.now(), blocked = new Set(busyKeys); let wake = Infinity;
  for(let i = 0; i < Q.length && inflight < 4;){
    const it = Q[i], ks = it.keys || (it.key ? [it.key] : []);
    if(ks.some(k => blocked.has(k))){ ks.forEach(k => blocked.add(k)); i++; continue; } // чекає на старіший запис того ж документа
    if(it.nb > t){ ks.forEach(k => blocked.add(k)); wake = Math.min(wake, it.nb); i++; continue; }
    Q.splice(i, 1); ks.forEach(k => blocked.add(k)); runItem(it);
  }
  clearTimeout(pump.t); if(wake < Infinity) pump.t = setTimeout(pump, Math.max(60, wake - Date.now()));
}
function runItem(it){
  inflight++; inflightItems.add(it); const ks = it.keys || (it.key ? [it.key] : []); ks.forEach(k => busyKeys.add(k));
  it.g = opCols(it.o).filter(c => SNAP_H.has(c)).map(c => [c, SNAP_GEN.get(c)]);
  Promise.resolve().then(() => execOp(it.o)).then(() => { offline = false; pending--; if(it.o){ const t = Date.now(); doneOps.push([it.id, it.o, t]); while(doneOps.length && (t - doneOps[0][2] > 10000 || doneOps.length > 20000)) doneOps.shift(); } if(it.cb) it.cb(null); }).catch(e => {
    const c = e && e.code;
    if(c === "unavailable" || c === "resource_exhausted" || c === "unauthorized"){
      it.tries++; if(c === "unavailable") offline = true;
      it.nb = Date.now() + (c === "unauthorized" ? 60000 : Math.min(30000, (c === "resource_exhausted" ? 3000 : 800) * 2 ** Math.min(it.tries, 5))) + Math.random() * 400;
      // повтор лишається на своєму місці в черзі (за порядком створення) і далі тримає залежність «проєкт ще створюється»
      it.retry = true; const j = Q.findIndex(x => x.id > it.id); Q.splice(j < 0 ? Q.length : j, 0, it); return;
    }
    pending--; if(!SELF && c !== "unauthorized") unsaved++; if(it.cb) it.cb(e); onWriteErr(e, it.o); if(SELF) resyncAll(); else if(it.o) resyncCols(it.o);
  }).finally(() => { inflight--; inflightItems.delete(it); ks.forEach(k => busyKeys.delete(k)); replaySnaps(it);
    if(it.retry) it.retry = false; else if(it.creates){ const n = (creating.get(it.creates) || 1) - 1; if(n > 0) creating.set(it.creates, n); else creating.delete(it.creates); } setSaveState(); persistOutbox(); pump(); });
}
window.addEventListener("online", wakeQueue);
/* Закриття / перезавантаження / «Назад» не викликає blur: незавершене редагування фіксуємо тут, до запису черги */
window.addEventListener("pagehide", () => { try{ flushEdits(); }catch(e){ /* сторінка закривається — зберігаємо, що встигнемо */ } writeOutbox(); });
document.addEventListener("visibilitychange", () => { if(document.visibilityState === "hidden"){ try{ flushEdits(); }catch(e){ /* сторінка закривається — зберігаємо, що встигнемо */ } writeOutbox(); } });
/* Масовий запис: сервер приймає пакет одним запитом, інші сховища записують по черзі (з тим самим порядком) */
function writeBatch(ops, key){
  if(!ops.length) return;
  if(DB.batch){ for(let i = 0; i < ops.length; i += 400) enqueueOp({op:"batch", ops:ops.slice(i, i + 400)}, key || "batch"); return; }
  for(const o of ops) enqueueOp(o); // кожен документ — своїм ключем: записи йдуть паралельно (до 4), порядок для одного документа зберігається
}
/* Те саме, що writeBatch, але з обіцянкою: чекає, доки сховище прийме або відхилить кожен запис; повертає відхилені помилки */
function writeTracked(ops, key){
  if(!ops.length) return Promise.resolve([]);
  return new Promise(res => {
    const errs = []; let left = 0; const cb = e => { if(e) errs.push(e); if(--left === 0) res(errs); };
    if(DB.batch){ for(let i = 0; i < ops.length; i += 400){ left++; enqueueOp({op:"batch", ops:ops.slice(i, i + 400)}, key || "batch", cb); } }
    else { left = ops.length; for(const o of ops) enqueueOp(o, null, cb); }
  });
}
const WRITE_ERRORS = []; // останні відхилені записи (для діагностики: window.__studio.writeErrors)
function onWriteErr(e, o){
  const c = e && e.code;
  WRITE_ERRORS.push({code:c || "?", message:String((e && e.message) || e).slice(0, 200), op:o ? {op:o.op, col:o.col, id:o.id} : null, at:Date.now()}); if(WRITE_ERRORS.length > 50) WRITE_ERRORS.shift();
  if(c === "invalid_argument"){
    if(SELF){ toast((e && e.serverMessage) || "Немає прав на цю дію"); refreshAccess(); return; }
    // одна відхилена зміна ще не означає відсутність прав: режим «лише перегляд» вмикаємо, тільки якщо сховище справді забороняє запис
    console.warn("Сховище не прийняло зміну", e);
    const why = String((e && e.message) || "").slice(0, 120);
    Promise.resolve(USER && USER.can ? USER.can("data.write") : null).then(can => {
      if(can === false){ setReadOnly(true); toast("У вас доступ лише на перегляд: зміну не збережено"); }
      else toast("Цю зміну не вдалося зберегти" + (why ? ": " + why : "") + ". Редагування доступне далі", {error:true});
    }, () => toast("Цю зміну не вдалося зберегти. Редагування доступне далі", {error:true}));
  }
  else if(c === "bad_request" || c === "not_found") toast((e && e.serverMessage) || "Сервер не прийняв зміну");
  else if(c === "unauthorized"){ /* сторінку входу показано окремо */ }
  else if(c === "quota_exceeded"){
    if(SELF) toast("Сервер не прийняв зміну: документ завеликий");
    else {
      setBanner("quota", "<b>Сховище claude.ai заповнене</b>: частину змін не збережено (до 5000 документів на всі проєкти разом). Видаліть непотрібні проєкти з кошика або перенесіть студію на власний сервер", [
        {label:"Відкрити кошик", act:() => { ackUnsaved(); S.homeView = "trash"; go(null); }}, {cls:"btn ghost", label:"Зрозуміло", act:ackUnsaved}]);
      if($("#editor").hidden && !onWriteErr.qt){ onWriteErr.qt = 1; setTimeout(() => { onWriteErr.qt = 0; }, 10000); toast("Сховище claude.ai заповнене: частину змін не збережено. Видаліть непотрібні проєкти з кошика"); }
    }
  }
  else if(c === "resource_exhausted") toast("Забагато змін за раз. Зачекайте хвилину");
  else toast("Не вдалося зберегти зміну. Перевірте з'єднання");
}
function ackUnsaved(){ unsaved = 0; hideBanner("quota"); setSaveState(); }
{ const es = $("#eStatus"); if(es) es.addEventListener("click", () => { if(unsaved) ackUnsaved(); }); }
function setSaveState(){
  const el = $("#eStatus"), hs = $("#hStatus");
  // у шапці — коротко, повний опис — у підказці
  let html, cls, tip;
  const D = '<span class="dot"></span>';
  if(unsaved > 0 && !pending){ html = D + 'Частину змін не збережено'; cls = "status warn"; tip = "Сховище не прийняло частину змін (див. повідомлення). Клацніть, щоб приховати"; }
  else if(!LIVE){ html = D + 'Лише локально'; cls = "status warn"; tip = "Лише в цьому браузері: спільне сховище недоступне, колеги змін не бачать"; }
  else if(SELF && ST.parked){ html = D + 'Призупинено'; cls = "status warn"; tip = "Вкладку призупинено · клацніть, щоб продовжити"; }
  else if(S.ro && !pending){ html = D + 'Лише перегляд'; cls = "status warn"; tip = "У вас доступ лише на перегляд"; }
  else if(SELF && !ST.ready){ html = D + 'Офлайн'; cls = "status warn"; tip = "Немає зв'язку з сервером…"; }
  else if(offline && pending > 0){ html = D + 'Офлайн · ' + plural(pending, "зміна", "зміни", "змін"); cls = "status warn"; tip = "Немає зв'язку: " + pending + " змін збережено в браузері й надішлються самі"; }
  else if(pending > 0){ html = D + 'Зберігаю…'; cls = "status busy"; tip = "Надсилаю зміни"; }
  else { html = D + 'Збережено'; cls = "status"; tip = "Збережено · бачать усі"; }
  if(el){ el.innerHTML = html; el.className = cls + " hide-sm"; el.dataset.tip = tip; el.removeAttribute("title"); }
  // екранному читачу — лише переходи в стан-попередження і з нього («Офлайн», «Збережено»), а не кожне «Зберігаю…»; на телефоні — крапка на «⋯»
  const txt = html.replace(/<[^>]*>/g, ""), em = $("#eMore");
  if(em){ em.dataset.st = cls === "status" ? "" : cls.split(" ")[1] || ""; em.setAttribute("aria-label", "Ще дії" + (cls === "status" ? "" : " · " + txt)); }
  setSaveState.txt = txt;
  const W = "status warn", was = setSaveState.cls;
  if(was !== undefined && was !== cls && S.pid){
    if(cls === W){ setSaveState.rec = false; announce(txt); } // увійшли в попередження (офлайн, лише перегляд…)
    else if(was === W) setSaveState.rec = true; // вийшли з нього: оголосимо, коли все збережеться, а не кожне «Зберігаю…»
  }
  if(setSaveState.rec && cls === "status"){ setSaveState.rec = false; if(S.pid) announce(txt); }
  setSaveState.cls = cls;
  if(hs){ const ok = LIVE && !(SELF && !ST.ready); hs.innerHTML = ok ? D + (SELF ? "Сервер" : "Спільний простір") : html; hs.className = ok ? "status" : "status warn"; if(ok) delete hs.dataset.tip; else hs.dataset.tip = tip; }
}

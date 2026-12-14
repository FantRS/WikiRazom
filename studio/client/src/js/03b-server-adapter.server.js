/* ===================== server adapter (власний сервер) ===================== */
/* Той самий інтерфейс, що й у сховища claude.ai (db, user, room), але поверх REST + Server-Sent Events сервера.
   Зміни надходять дельтами {seq, col, id, op, data}: клієнт тримає копію колекції й застосовує лише різницю. */
const HTTP_CODE = {401:"unauthorized", 403:"invalid_argument", 404:"not_found", 413:"quota_exceeded", 429:"resource_exhausted"};
async function api(method, path, body, opts){
  opts = opts || {};
  const init = {method, credentials:"same-origin", headers:{}};
  if(body !== undefined){ init.headers["Content-Type"] = opts.type || "application/json"; init.body = opts.raw ? body : JSON.stringify(body); }
  // запис іде від імені того, хто відкрив цю вкладку: якщо в сусідній вкладці увійшли під іншим, сервер відмовить
  if(ST.me && ST.me.id && method !== "GET") init.headers["X-Studio-User"] = ST.me.id;
  // завислий запит не повинен назавжди блокувати чергу: після тайм-ауту він повториться як «немає зв'язку»
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const to = ctl ? setTimeout(() => ctl.abort(), opts.timeout || (opts.raw ? 180000 : 45000)) : 0;
  if(ctl) init.signal = ctl.signal;
  let r;
  try{ r = await fetch("api/" + path, init); }catch(e){ clearTimeout(to); console.error("fetch fail", path, e && e.message); const er = new Error("Немає зв'язку з сервером"); er.code = "unavailable"; throw er; }
  clearTimeout(to);
  if(r.status === 401 && !opts.quiet401){ showAuth(); const er = new Error("Потрібен вхід"); er.code = "unauthorized"; throw er; }
  if(!r.ok){
    let msg = "", code = ""; try{ const j = await r.json(); msg = j.error || ""; code = j.code || ""; }catch(e){ /* відповідь без JSON — лишається загальне повідомлення */ }
    if(code === "user_changed"){ toast(msg); setTimeout(() => location.reload(), 1500); const er = new Error(msg); er.code = "unauthorized"; throw er; }
    const er = new Error(msg || "Помилка " + r.status); er.code = HTTP_CODE[r.status] || (r.status >= 500 ? "unavailable" : "bad_request"); er.status = r.status; er.serverMessage = msg; throw er;
  }
  if(opts.blob) return r.blob();
  return r.status === 204 ? null : r.json();
}
const dbPath = (c, id) => "db/" + c.split("/").map(encodeURIComponent).join("/") + (id ? "/" + encodeURIComponent(id) : "");
/* документи знімка — у порядку id; відсортований список id запам'ятовується в слухачі (L.order) і скидається лише тоді, коли
   документ з'явився або зник: зміна полів наявного документа не сортує заново всю колекцію */
const snapOfDocs = (map, L) => { let ids = L && L.order; if(!ids){ ids = [...map.keys()].sort(); if(L) L.order = ids; } const docs = ids.map(id => { const d = map.get(id); return {id, exists:true, data:() => d}; }); return {docs, size:docs.length, empty:!docs.length}; };
const setL = (L, m) => { if(m.op === "del"){ if(L.docs.delete(m.id)) L.order = null; } else { if(!L.docs.has(m.id)) L.order = null; L.docs.set(m.id, m.data); } };

function whenStreamReady(fn){ if(ST.ready) fn(); else ST.waiters.push(fn); }
function emitL(L){ if(L.timer || !L.alive) return; L.timer = setTimeout(() => { L.timer = 0; if(L.alive && L.ready) L.fn(snapOfDocs(L.docs, L)); }, 16); }
async function loadL(c, L, attempt = 0){
  L.ready = false; L.buf = []; const gen = L.gen = (L.gen || 0) + 1;
  try{
    const r = await api("GET", dbPath(c));
    if(!L.alive || L.gen !== gen) return; // застаріла відповідь не повинна затирати новіші зміни
    L.docs = new Map(r.docs.map(d => [d.id, d.data])); L.seq = r.seq; L.order = null;
    for(const m of L.buf) if(m.seq > L.seq){ L.seq = m.seq; setL(L, m); }
    L.buf = []; L.ready = true; emitL(L);
  }catch(e){
    if(!L.alive || L.gen !== gen) return;
    if(e && e.code === "unauthorized") return;
    if(attempt < 6){ setTimeout(() => { if(L.alive && L.gen === gen) loadL(c, L, attempt + 1); }, 1500 * (attempt + 1)); return; }
    toast("Не вдалося завантажити дані з сервера. Оновіть сторінку"); if(L.onErr) L.onErr(e);
  }
}
/* Записи не дійшли (429, обрив, 4xx): перечитуємо колекції, щоб екран показував те, що справді на сервері */
function resyncAll(){ clearTimeout(resyncAll.t); resyncAll.t = setTimeout(() => { for(const [c, set] of ST.listeners) for(const L of set) loadL(c, L); }, 1200); }
const subCall = (c, on) => (ST.chain = ST.chain.catch(() => {}).then(() => api("POST", `stream/${ST.cid}/sub`, {col:c, on})));
function connectStream(){
  if(ST.es || !SELF) return;
  const es = new EventSource("api/stream"); ST.es = es;
  es.addEventListener("hello", async ev => {
    const d = JSON.parse(ev.data); ST.cid = d.cid; ST.subbed = new Set(); const hn = ++ST.helloN;
    const cols = [...ST.listeners.keys()];
    const Ls = c => ST.listeners.get(c) || []; // поки чекали підписки, користувач міг закрити проєкт
    for(const c of cols) for(const L of Ls(c)){ L.ready = false; L.buf = []; L.hn = hn; }
    try{
      for(const c of cols){ if(!ST.listeners.has(c)) continue; let ok = false; for(let i = 0; i < 4 && !ok && hn === ST.helloN; i++){ try{ await subCall(c, true); ok = true; }catch(e){ await new Promise(r => setTimeout(r, 800 * (i + 1))); } } }
      if(hn !== ST.helloN) return;
      ST.ready = true; setSaveState(); wakeQueue();
      for(const c of cols) for(const L of Ls(c)) loadL(c, L);
      if(ST.room) ST.room.rejoin();
    }finally{ if(hn === ST.helloN){ ST.ready = true; ST.waiters.splice(0).forEach(f => { try{ f(); }catch(e){ console.error(e); } }); } }
  });
  es.addEventListener("change", ev => {
    const m = JSON.parse(ev.data); const set = ST.listeners.get(m.col); if(!set) return;
    for(const L of set){
      if(!L.ready){ L.buf.push(m); continue; }
      if(m.seq <= L.seq) continue;
      L.seq = m.seq; setL(L, m); emitL(L);
    }
  });
  es.addEventListener("presence", ev => { const m = JSON.parse(ev.data); if(ST.room && ST.room.name === m.room) ST.room.onServer(m.peers); });
  es.addEventListener("reset", () => { for(const [c, set] of ST.listeners) for(const L of set) loadL(c, L); });
  es.addEventListener("access", () => refreshAccess());
  // сервер закрив потік: вийшли з облікового запису або забагато відкритих вкладок
  es.addEventListener("bye", ev => { let d = {}; try{ d = JSON.parse(ev.data); }catch(e){ /* пошкоджений JSON — лишається типове значення */ } es.close(); ST.es = null; ST.cid = null; ST.ready = false;
    if(d.reason === "evicted"){ ST.parked = true; setSaveState(); toast("Забагато відкритих вкладок студії: ця призупинена. Клацніть по ній, щоб продовжити"); }
    else api("GET", "auth/me", undefined, {quiet401:true}).then(h => { if(h && !h.user){ ST.expired = true; showAuth(); } else connectStream(); }).catch(() => setTimeout(connectStream, 3000)); });
  for(const ev of ["hello", "change", "presence", "ping", "reset", "access"]) es.addEventListener(ev, () => { ST.lastMsg = Date.now(); });
  ST.lastMsg = Date.now();
  es.onerror = () => {
    ST.ready = false; setSaveState();
    if(es.readyState === 2){
      ST.es = null; ST.cid = null;
      api("GET", "auth/me", undefined, {quiet401:true}).then(h => { if(h && !h.user){ ST.expired = true; showAuth(); } else setTimeout(connectStream, 2000); }).catch(() => setTimeout(connectStream, 3000));
    }
  };
}
/* Сторож потоку: сервер шле ping кожні 20 с; якщо тиша довша за 50 с (сон ноутбука, зміна Wi-Fi) — перепідключаємося */
setInterval(() => { if(!SELF || !ST.es || ST.parked) return; if(Date.now() - (ST.lastMsg || 0) > 50000){ try{ ST.es.close(); }catch(e){ /* з'єднання вже закрите */ } ST.es = null; ST.cid = null; ST.ready = false; setSaveState(); connectStream(); } }, 10000);
/* Прихована вкладка через 30 с відпускає свій потік (браузер дає лише 6 з'єднань на сервер), повернення — перепідключення */
let hideT = 0;
document.addEventListener("visibilitychange", () => {
  if(!SELF) return;
  clearTimeout(hideT);
  if(document.hidden){ hideT = setTimeout(() => { if(document.hidden && ST.es){ ST.parked = true; try{ ST.es.close(); }catch(e){ /* з'єднання вже закрите */ } ST.es = null; ST.cid = null; ST.ready = false; } }, 30000); }
  else if(ST.parked || !ST.es){ ST.parked = false; if(ST.listeners.size) connectStream(); }
});
addEventListener("focus", () => { if(SELF && ST.parked && !document.hidden){ ST.parked = false; if(ST.listeners.size) connectStream(); } });
/* Права змінилися (роль, доступ до проєктів): перечитуємо свою роль і список проєктів, відкритий проєкт — лише якщо доступ лишився */
async function refreshAccess(){
  let h; try{ h = await api("GET", "auth/me", undefined, {quiet401:true}); }catch(e){ return; }
  if(!h || !h.user){ ST.expired = true; showAuth(); return; }
  ST.me = h.user; setReadOnly(h.user.role === "viewer");
  for(const [c, set] of ST.listeners) for(const L of set) loadL(c, L);
  if(S.pid && h.user.access !== "all" && h.user.role !== "admin" && !h.user.access.includes(S.pid)){ toast("Вам закрили доступ до цього проєкту"); location.hash = ""; }
}
function serverListen(c, fn, onErr){
  const L = {fn, onErr, alive:true, ready:false, docs:new Map(), buf:[], seq:0, timer:0};
  if(!ST.listeners.has(c)) ST.listeners.set(c, new Set());
  const first = ST.listeners.get(c).size === 0;
  ST.listeners.get(c).add(L);
  connectStream();
  whenStreamReady(async () => {
    if(!L.alive || L.hn === ST.helloN) return; // цю колекцію вже підписав і завантажив обробник hello
    // підписка могла випередити створення проєкту (пакет ще в черзі): кілька спроб, потім — помилка, а не вічне «Відкриваю схему…»
    let err = null;
    for(let i = 0; i < 5 && L.alive; i++){ try{ if(first || !ST.subbed || !ST.subbed.has(c)) await subCall(c, true); err = null; break; }catch(e){ err = e; await new Promise(r => setTimeout(r, 700 * (i + 1))); } }
    if(err){ if(onErr) onErr(err); else toast("Не вдалося підписатися на зміни: " + err.message); return; }
    (ST.subbed = ST.subbed || new Set()).add(c);
    loadL(c, L);
  });
  return () => {
    L.alive = false; const set = ST.listeners.get(c); if(!set) return; set.delete(L);
    if(!set.size){ ST.listeners.delete(c); if(ST.subbed) ST.subbed.delete(c); if(ST.cid) subCall(c, false).catch(() => {}); }
  };
}
function makeServerDb(){
  return {
    collection(c){ return {
      doc(id){ return {
        set:d => api("PUT", dbPath(c, id), d).then(() => {}),
        update:d => api("PATCH", dbPath(c, id), d).then(() => {}),
        delete:() => api("DELETE", dbPath(c, id)).then(() => {}),
        get:async () => { try{ const r = await api("GET", dbPath(c, id)); return {id, exists:true, data:() => r.data}; }catch(e){ if(e.code === "not_found") return {id, exists:false, data:() => undefined}; throw e; } }
      }; },
      get:async () => { const r = await api("GET", dbPath(c)); return snapOfDocs(new Map(r.docs.map(d => [d.id, d.data]))); },
      onSnapshot:(fn, onErr) => serverListen(c, fn, onErr)
    }; },
    // skipMissing: правка документа, який тим часом видалив хтось інший, пропускається, а не воскрешає його
    // сервер пропустив частину (блок/стрілку вже видалили): на екрані лишилися б «фантоми» — перечитуємо колекції
    batch:ops => api("POST", "batch", {skipMissing:true, ops:ops.map(o => ({op:o.op, path:o.col + "/" + o.id, data:o.data}))}).then(r => { if(r && typeof r.applied === "number" && r.applied < ops.length) resyncAll(); })
  };
}

/* --- користувачі --- */
const avatarFor = (name, color) => "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${color}"/><text x="16" y="21.5" font-family="sans-serif" font-size="15" font-weight="700" fill="#fff" text-anchor="middle">${esc((name || "?").slice(0, 1).toUpperCase())}</text></svg>`);
async function loadDirectory(){ const r = await api("GET", "users"); ST.dir = new Map(r.users.map(u => [u.id, u])); }
function makeServerUser(){
  const prof = u => ({id:u.id, name:u.name, avatarUrl:avatarFor(u.name, u.color), color:u.color, email:null, isMe:!!(ST.me && u.id === ST.me.id), guest:false});
  return {
    id:async () => ST.me.id, name:async () => ST.me.name,
    me:async () => ({...prof({id:ST.me.id, name:ST.me.name, color:"#0e7c6b"}), id:ST.me.id}),
    isOwner:async () => ST.me.role === "admin", canEdit:async () => ST.me.role === "admin",
    can:async cap => cap === "data.write" ? ST.me.role !== "viewer" : null,
    profiles:async ids => {
      ids = [].concat(ids);
      if(ids.some(i => i && !ST.dir.has(i))){ try{ await loadDirectory(); }catch(e){ /* довідник недоступний — покажемо, що є */ } }
      const out = {};
      for(const i of ids){ const u = ST.dir.get(i); out[i] = u ? prof(u) : {id:i, name:"", avatarUrl:avatarFor("?", "#98a2b3"), color:"#98a2b3", email:null, isMe:false, guest:false}; }
      return out;
    },
    search:async q => { if(!ST.dir.size){ try{ await loadDirectory(); }catch(e){ /* довідник недоступний — покажемо, що є */ } } q = String(q || "").toLowerCase(); return [...ST.dir.values()].filter(u => u.name.toLowerCase().includes(q)).slice(0, 8).map(prof); }
  };
}

/* --- присутність (курсори, «редагує», презентація) --- */
function makeServerRoom(){
  return {
    connected:() => ST.ready,
    async join(name){
      const handlers = new Set(); let state = {}, peers = [], sendT = 0, left = false;
      const R = {
        name,
        rejoin(){ api("POST", `stream/${ST.cid}/room`, {room:name}).then(() => { if(Object.keys(state).length) send(); }).catch(() => {}); },
        onServer(list){
          peers = list.map(p => ({peer:p.peer, by:p.by, isMe:!!(ST.me && p.by === ST.me.id), sameTab:p.peer === ST.cid, kind:"viewer", guest:false, presence:p.peer === ST.cid ? {...state} : p.presence, updatedAt:p.updatedAt}));
          const ch = {peers, joined:[], left:[], updated:[]}; handlers.forEach(h => h(ch));
        }
      };
      const send = () => { sendT = 0; if(left || !ST.cid) return; api("POST", `stream/${ST.cid}/presence`, {state}).catch(() => {}); };
      ST.room = R;
      whenStreamReady(() => R.rejoin());
      return {
        presence(patch){ for(const [k, v] of Object.entries(patch)){ if(v === null) delete state[k]; else state[k] = v; } if(!sendT) sendT = setTimeout(send, 250); return Promise.resolve(); },
        peers:() => peers, emit:() => Promise.resolve(), on:() => () => {},
        onPeers(fn){ handlers.add(fn); return () => handlers.delete(fn); },
        leave(){ left = true; clearTimeout(sendT); if(ST.room === R){ ST.room = null; if(ST.cid) api("POST", `stream/${ST.cid}/room`, {room:""}).catch(() => {}); } return Promise.resolve(); }
      };
    }
  };
}

/* --- помічник ІІ через сервер --- */
function makeServerSample(){
  const fn = async (input, opts) => {
    const r = await api("POST", "ai", {input:typeof input === "string" ? input : JSON.stringify(input), ...(opts && opts.task ? {task:opts.task} : {})});
    if(opts && opts.onText) opts.onText({text:r.text, delta:r.text});
    return {text:r.text, truncated:!!r.truncated};
  };
  fn.json = async input => (await api("POST", "ai", {input, json:true, task:"text-to-diagram"})).json;
  return fn;
}

/* --- завантаження файлів без claude.ai --- */
const blobDownloader = {save:async ({filename, data}) => {
  const blob = data instanceof Blob ? data : new Blob([data], {type:"application/octet-stream"});
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}};

/* --- вхід: облікові записи керуються в WikiRazom, тому без сесії студія відсилає на її сторінку входу й повертає сюди --- */
function showAuth(){
  if(WIKI || location.pathname.startsWith("/studio/")){
    location.replace("/login?next=" + encodeURIComponent(location.pathname + location.hash));
    return;
  }
  if($("#authForm")) return;
  const setup = ST.health && ST.health.setup;
  document.body.insertAdjacentHTML("beforeend", `<div class="auth"><form id="authForm" class="auth-card">
    <h1>${setup ? "Створення адміністратора" : "Вхід у Studio"}</h1>
    ${setup === "token" ? '<label class="lbl">Код налаштування<input type="password" id="auCode" required></label>' : ""}
    ${setup ? '<label class="lbl">Ім’я<input id="auName" autocomplete="name"></label>' : ""}
    <label class="lbl">Логін<input id="auLogin" autocomplete="username" required></label>
    <label class="lbl">Пароль<input id="auPass" type="password" autocomplete="${setup ? "new-password" : "current-password"}" required></label>
    <div id="auErr" class="auth-err" role="alert" hidden></div>
    <button id="auGo" class="btn primary" type="submit">${setup ? "Створити" : "Увійти"}</button>
  </form></div>`);
  $("#authForm").addEventListener("submit", async e=>{
    e.preventDefault();
    const btn=$("#auGo"), err=$("#auErr");
    btn.disabled=true; err.hidden=true;
    try {
      await api("POST", setup ? "auth/setup" : "auth/login", {
        login:$("#auLogin").value, password:$("#auPass").value,
        name:$("#auName")?.value, setupToken:$("#auCode")?.value
      }, {quiet401:true});
      location.reload();
    } catch(ex) {
      err.textContent=ex.message; err.hidden=false; btn.disabled=false;
    }
  });
}
/* запуск на власному сервері (викликає 99-boot.js): обліковий запис, сесія, права */
async function bootServer(){
  let h = null;
  try{ h = await api("GET", "auth/me", undefined, {quiet401:true}); }catch(e){ /* сервер недоступний — обробляється нижче */ }
  if(!h){
    document.body.insertAdjacentHTML("beforeend", `<div class="auth"><div class="auth-card"><h1>Сервер недоступний</h1><p class="hint">Не вдалося з'єднатися зі Студією схем. Перевірте, що сервер запущено, і оновіть сторінку.</p><button class="btn primary" id="reloadBtn" style="width:100%;height:40px">Оновити</button></div></div>`);
    $("#reloadBtn").addEventListener("click", () => location.reload());
    return;
  }
  ST.health = h; WIKI = h.wiki === true;
  if(!h.user){ showAuth(); return; }
  ST.me = h.user; S.me = h.user.id; S.role = h.user.role;
  DB = makeServerDb(); USER = makeServerUser(); ROOM = makeServerRoom(); DL = blobDownloader; LIVE = true;
  if(h.ai) SAMPLE = makeServerSample();
  try{ await loadDirectory(); S.prof = Object.fromEntries([...ST.dir.values()].map(u => [u.id, {id:u.id, name:u.name, avatarUrl:avatarFor(u.name, u.color), color:u.color}])); }catch(e){ /* довідник недоступний — покажемо, що є */ }
  if(h.user.role === "viewer") setReadOnly(true);
  if(h.user.kind === "user") document.body.dataset.role = h.user.role;
  if(WIKI) mountWikiWorkspace();
  startApp({}); restoreOutbox();
}

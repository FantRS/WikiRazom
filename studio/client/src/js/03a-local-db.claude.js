/* ===================== локальне сховище (лише збірка claude.ai, без window.claude) ===================== */
/* Локальне сховище (без claude.ai): поводиться так само суворо, як сховище claude.ai (runtime contract 0.2.63),
   щоб помилки, які там трапляться, видно було й тут: update лише наявного документа, {__delete__} лише в update,
   документ до 256 КБ і 32 рівнів, не більше 5000 документів, знімки заморожені, до 64 підписок, граматика шляхів. */
const dbErr = (code, message) => Object.assign(new Error(message), {code});
function checkPath(p, even){
  const segs = String(p).split("/");
  if(segs.length > 16 || String(p).length > 1000 || !segs.every(x => SEG_RE.test(x)) || (segs.length % 2 === 0) !== even) throw new TypeError("Некоректний шлях у сховищі: " + p);
}
function deepFreeze(o){ if(o && typeof o === "object" && !Object.isFrozen(o)){ Object.freeze(o); for(const v of Object.values(o)) deepFreeze(v); } return o; }
function bodyCheck(d, allowDelete){
  if(!d || typeof d !== "object" || Array.isArray(d)) throw dbErr("invalid_argument", "Документ має бути об'єктом");
  let depth = 0;
  const walk = (v, lvl) => {
    if(lvl > depth) depth = lvl;
    if(Array.isArray(v)){ for(const x of v){ if(x && typeof x === "object" && !Array.isArray(x) && x.__delete__ === true) throw dbErr("invalid_argument", "__delete__ усередині масиву"); walk(x, lvl + 1); } }
    else if(v && typeof v === "object"){ if(v.__delete__ === true && !allowDelete) throw dbErr("invalid_argument", "set не приймає {__delete__:true}"); for(const x of Object.values(v)) walk(x, lvl + 1); }
  };
  walk(d, 1);
  if(depth > DB_LIMITS.depth) throw dbErr("invalid_argument", "Документ глибший за 32 рівні");
}
const enc = new TextEncoder();
function sizeCheck(d){ const j = JSON.stringify(d); if(j.length * 3 > DB_LIMITS.docBytes && enc.encode(j).length > DB_LIMITS.docBytes) throw dbErr("invalid_argument", "Документ більший за 256 КБ"); }
function makeLocalDb(){
  const KEY = "studio-schem-local-v2", TOMB = "#del"; let data = {}; // TOMB — не колекція (# не дозволено в шляхах)
  const subs = new Map(); let subCount = 0;
  let warned = 0;
  let raw = null, dirtySave = false; // raw — останній прочитаний/записаний рядок: перечитуємо базу, лише якщо її змінила інша вкладка
  /* Дві вкладки пишуть ту саму базу одним ключем: перед записом зливаємо чужу версію з власними незаписаними документами (pend),
     а власні записи останніх 3 с (mine: було/стало) повертаємо, якщо інша вкладка, записавши свою стару копію, їх затерла */
  const pend = new Map(), mine = new Map(), J = v => v === undefined ? undefined : JSON.stringify(v);
  // запис усієї бази в localStorage дорогий: усі зміни одного такту зберігаються одним записом
  const save = (c, id) => { pend.set(c + "/" + id, [c, id]); if(dirtySave) return; dirtySave = true; setTimeout(flush, 0); };
  addEventListener("pagehide", () => flush());
  function flush(){
    if(!dirtySave && !pend.size) return; dirtySave = false; reload();
    let base = {}; try{ base = JSON.parse(raw || "{}") || {}; }catch(e){ /* пошкоджений JSON — лишається типове значення */ }
    const now = Date.now();
    // TOMB — службовий запис «що й коли видалено»: інша вкладка не поверне свідомо видалений документ як «затертий»
    const tomb = {}; for(const [k, t] of Object.entries(data[TOMB] || {})) if(now - t < 10000) tomb[k] = t;
    for(const [k, [c, id]] of pend){ const b = J(base[c] && base[c][id]), a = J(data[c] && data[c][id]), m = mine.get(k); if(a === undefined && b !== undefined) tomb[k] = now; if(m && now - m.t < 3000){ m.after = a; m.t = now; } else mine.set(k, {c, id, before:b, after:a, t:now}); }
    if(Object.keys(tomb).length) data[TOMB] = tomb; else delete data[TOMB];
    try{ const s = JSON.stringify(data); localStorage.setItem(KEY, s); raw = s; pend.clear(); }
    catch(e){ if(now - warned > 5000){ warned = now; toast("Зміни НЕ збережено: сховище браузера заповнене (або вимкнене). Звільніть місце — студія спробує ще раз"); } }
  }
  /* перечитувати всю базу (сотні КБ) перед кожною операцією дорого: інша вкладка змінює її лише разом із подією storage
     (до неї браузер і так віддає попередню копію), тож перечитуємо після такої події, а без неї — не частіше ніж раз на секунду */
  let ext = true, lastRead = 0;
  const reload = () => { const t0 = Date.now(); if(!ext && t0 - lastRead < 1000) return; ext = false; lastRead = t0; try{ const r = localStorage.getItem(KEY); if(r === raw) return; const fresh = JSON.parse(r || "{}") || {};
    for(const [c, id] of pend.values()){ const v = data[c] && data[c][id]; if(v) (fresh[c] = fresh[c] || {})[id] = v; else if(fresh[c]) delete fresh[c][id]; }
    let again = false; const now = Date.now();
    for(const [k, m] of mine){ if(now - m.t > 3000){ mine.delete(k); continue; } const cur = J(fresh[m.c] && fresh[m.c][m.id]); if(cur === m.after || cur !== m.before || (cur === undefined && ((fresh[TOMB] || {})[k] || 0) >= m.t)) continue;
      if(m.after !== undefined) (fresh[m.c] = fresh[m.c] || {})[m.id] = JSON.parse(m.after); else if(fresh[m.c]) delete fresh[m.c][m.id]; pend.set(k, [m.c, m.id]); again = true; }
    raw = r; data = fresh; order.clear(); for(const c of subs.keys()) notify(c); if(again && !dirtySave){ dirtySave = true; setTimeout(flush, 0); } }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } };
  const total = () => { let n = 0; for(const k in data) if(k !== TOMB) n += Object.keys(data[k] || {}).length; return n; };
  const frozen = new Map(); // той самий об'єкт для незміненого документа, як у claude.ai
  const fz = (c, id, d) => { let fc = frozen.get(c); if(!fc) frozen.set(c, fc = new Map()); const f = fc.get(id); if(f && f.src === d) return f.v; const v = deepFreeze(clone(d)); fc.set(id, {src:d, v}); return v; };
  // відсортований список id колекції запам'ятовується, доки в ній не з'явився чи не зник документ (зміна полів порядку не міняє)
  const order = new Map(), ids = c => { const o = data[c] || {}; let a = order.get(c); if(!a || a.src !== o){ a = {src:o, ids:Object.keys(o).sort()}; order.set(c, a); } return a.ids; };
  const snapOf = c => { const o = data[c] || {}; const docs = ids(c).map(id => { const v = fz(c, id, o[id]); return {id, exists:true, data:() => v}; }); return {docs, size:docs.length, empty:!docs.length}; };
  const dirty = new Set();
  const notify = c => { if(!dirty.size) queueMicrotask(() => { const cs = [...dirty]; dirty.clear(); for(const x of cs){ const snap = snapOf(x); (subs.get(x) || []).forEach(s => s.fn(snap)); } }); dirty.add(c); };
  window.addEventListener("storage", ev => { if(ev.key === KEY || ev.key === null){ ext = true; reload(); for(const c of subs.keys()) notify(c); } });
  reload();
  const guard = f => { try{ return Promise.resolve(f()); }catch(e){ return Promise.reject(e); } };
  return {collection(c){ checkPath(c, false); return {
    doc(id){ checkPath(c + "/" + id, true); return {
      set(d){ return guard(() => { bodyCheck(d, false); sizeCheck(d); reload(); const ex = data[c] && data[c][id]; if(!ex && total() >= DB_LIMITS.docs) throw dbErr("quota_exceeded", "У сховищі вже 5000 документів"); if(!ex) order.delete(c); (data[c] = data[c] || {})[id] = clone(d); save(c, id); notify(c); }); },
      update(d){ return guard(() => { bodyCheck(d, true); reload(); const cur = data[c] && data[c][id]; if(!cur) throw dbErr("invalid_argument", "update: документа не існує"); const next = mergePatch(cur, clone(d)); sizeCheck(next); data[c][id] = next; save(c, id); notify(c); }); },
      delete(){ return guard(() => { reload(); if(data[c]) delete data[c][id]; order.delete(c); save(c, id); notify(c); }); },
      get(){ return guard(() => { reload(); const d = data[c] && data[c][id]; return {id, exists:!!d, data:() => d ? fz(c, id, d) : undefined}; }); }
    }; },
    get(){ return guard(() => { reload(); return snapOf(c); }); },
    onSnapshot(fn, err){
      if(subCount >= DB_LIMITS.subs){ queueMicrotask(() => err ? err(dbErr("resource_exhausted", "Понад 64 підписки")) : console.error("Понад 64 підписки на сховище")); return () => {}; }
      const s = {fn}; subCount++;
      if(!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(s); queueMicrotask(() => { if(subs.get(c) && subs.get(c).has(s)) fn(snapOf(c)); });
      let done = false; return () => { if(done) return; done = true; subCount--; subs.get(c).delete(s); };
    }
  }; }};
}

// Імітація середовища claude.ai для e2e (addInitScript): window.claude.use("db" | "user" | "room" | "sample") зі спільною базою в пам'яті.
// Поводиться як справжнє сховище артефакту (runtime contract): затримка кожної операції (LAT мс), заморожені знімки,
// не більше 5000 документів (quota_exceeded), документ до 256 КБ (invalid_argument), update лише наявного документа,
// {__delete__:true} — лише в update. Керування з тесту — window.__mock:
//   data       — колекції {шлях: {id: документ}}
//   offline    — true: кожна операція відхиляється з кодом unavailable (немає зв'язку)
//   quota      — межа кількості документів (типово 5000)
//   hook(op, col, id) — викликається перед кожним записом (напр. щоб «інший учасник» саме тоді видалив документ)
//   calls, maxInflight — лічильники для перевірок
// persist: ключ localStorage, де база переживає перезавантаження сторінки (для перевірок офлайн-черги).
module.exports = ({LAT = 80, seed = "", persist = "", quota = 5000} = {}) => `(() => {
  const LAT = ${+LAT}, PERSIST = ${JSON.stringify(persist)};
  let data = {}; try{ if(PERSIST) data = JSON.parse(localStorage.getItem(PERSIST) || "{}"); }catch(e){ data = {}; }
  ${seed}
  const subs = new Map(); let inflight = 0;
  const M = window.__mock = {data, maxInflight:0, calls:0, offline:false, quota:${+quota}, rejected:[]};
  const save = () => { if(PERSIST) try{ localStorage.setItem(PERSIST, JSON.stringify(data)); }catch(e){ /* лише для перезавантаження */ } };
  const err = (code, m) => Object.assign(new Error(m), {code});
  const delay = f => new Promise((res, rej) => { inflight++; M.calls++; M.maxInflight = Math.max(M.maxInflight, inflight);
    setTimeout(() => { inflight--; try{ if(M.offline) throw err("unavailable", "offline"); res(f()); }catch(e){ M.rejected.push(e.code); rej(e); } }, LAT); });
  const freeze = o => { if(o && typeof o === "object" && !Object.isFrozen(o)){ Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
  const hasDel = v => v && typeof v === "object" && (v.__delete__ === true || Object.values(v).some(hasDel));
  const merge = (b, p) => { const o = {...(b || {})}; for(const [k, v] of Object.entries(p)){ if(v && typeof v === "object" && !Array.isArray(v)){ if(v.__delete__ === true){ delete o[k]; continue; } o[k] = merge(o[k] && typeof o[k] === "object" && !Array.isArray(o[k]) ? o[k] : {}, v); } else o[k] = v; } return o; };
  const total = () => Object.values(data).reduce((n, c) => n + Object.keys(c).length, 0);
  const bytes = d => new TextEncoder().encode(JSON.stringify(d)).length;
  const snap = c => { const docs = Object.entries(data[c] || {}).sort(([a], [b]) => a < b ? -1 : 1).map(([id, d]) => ({id, exists:true, data:() => freeze(d)})); return {docs, size:docs.length, empty:!docs.length}; };
  const notify = c => setTimeout(() => (subs.get(c) || []).forEach(f => f(snap(c))), LAT / 2);
  M.push = c => notify(c); M.total = total; M.save = save; const H = (op, c, id) => { if(M.hook) M.hook(op, c, id); };
  const db = {collection(c){ return {
    doc(id){ return {
      set:d => delay(() => { H("set", c, id); if(hasDel(d)) throw err("invalid_argument", "set не приймає {__delete__:true}"); const ex = data[c] && data[c][id]; if(!ex && total() >= M.quota) throw err("quota_exceeded", "Понад " + M.quota + " документів"); if(bytes(d) > 262144) throw err("invalid_argument", "Документ більший за 256 КБ"); (data[c] = data[c] || {})[id] = freeze(JSON.parse(JSON.stringify(d))); save(); notify(c); }),
      update:d => delay(() => { H("update", c, id); const cur = data[c] && data[c][id]; if(!cur) throw err("invalid_argument", "update: документа немає"); const nv = merge(cur, JSON.parse(JSON.stringify(d))); if(bytes(nv) > 262144) throw err("invalid_argument", "Документ більший за 256 КБ"); data[c][id] = freeze(nv); save(); notify(c); }),
      delete:() => delay(() => { H("delete", c, id); if(data[c]) delete data[c][id]; save(); notify(c); }),
      get:() => delay(() => { const d = data[c] && data[c][id]; return {id, exists:!!d, data:() => d && freeze(d)}; })
    }; },
    get:() => delay(() => snap(c)),
    onSnapshot(fn){ if(!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(fn); setTimeout(() => fn(snap(c)), LAT); return () => subs.get(c).delete(fn); }
  }; }};
  const user = {id:async () => "u1", name:async () => "Тестер", me:async () => ({id:"u1", name:"Тестер"}), can:async () => true, profiles:async ids => Object.fromEntries([].concat(ids).map(i => [i, {id:i, name:"Тестер"}])), search:async () => []};
  window.claude = {use:async name => name === "db" ? db : name === "user" ? user : null};
})();`;

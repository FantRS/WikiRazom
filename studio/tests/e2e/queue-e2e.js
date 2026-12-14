// e2e черги записів і синхронізації сховища (обидві цілі): node tests/e2e/queue-e2e.js
// Перевіряє: офлайн-черга не дублюється, створення проєкту без зв'язку, збереження черги під час потоку записів, квота claude.ai,
// пропущені сервером стрілки, пакети при зсуві, версії частинами, остаточне видалення, прибирання вкладень, дві вкладки локального
// режиму, журнал одним документом, імпорт файлу експорту з перевіркою місця, сумісність зі старою версією студії.
const path = require("path"), fs = require("fs"), os = require("os");
const PATHS = require("./paths"); const {createApp} = require(PATHS.app);
const PW = process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright";
const {chromium} = require(PW);
const wait = ms => new Promise(r => setTimeout(r, ms));
let fail = 0; const errs = [];
const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
const mockClaude = (LAT, seed) => `(() => {
  const LAT = ${LAT}, data = {}; ${seed || ""}
  const subs = new Map(); window.__mock = {data};
  const delay = f => new Promise((res, rej) => setTimeout(() => { try{ res(f()); }catch(e){ rej(e); } }, LAT));
  const err = (code, m) => Object.assign(new Error(m), {code});
  const merge = (b, p) => { const o = {...(b || {})}; for(const [k, v] of Object.entries(p)){ if(v && typeof v === "object" && !Array.isArray(v)){ if(v.__delete__ === true){ delete o[k]; continue; } o[k] = merge(o[k] && typeof o[k] === "object" ? o[k] : {}, v); } else o[k] = v; } return o; };
  const snap = c => { const docs = Object.entries(data[c] || {}).sort(([a], [b]) => a < b ? -1 : 1).map(([id, d]) => ({id, exists:true, data:() => d})); return {docs, size:docs.length, empty:!docs.length}; };
  const notify = c => setTimeout(() => (subs.get(c) || []).forEach(f => f(snap(c))), LAT / 2);
  const db = {collection(c){ return {
    doc(id){ return {
      set:d => delay(() => { (data[c] = data[c] || {})[id] = Object.freeze(JSON.parse(JSON.stringify(d))); notify(c); }),
      update:d => delay(() => { const cur = data[c] && data[c][id]; if(!cur) throw err("invalid_argument", "update: missing"); data[c][id] = Object.freeze(merge(cur, JSON.parse(JSON.stringify(d)))); notify(c); }),
      delete:() => delay(() => { if(data[c]) delete data[c][id]; notify(c); }),
      get:() => delay(() => { const d = data[c] && data[c][id]; return {id, exists:!!d, data:() => d}; })
    }; },
    get:() => delay(() => snap(c)),
    onSnapshot(fn){ if(!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(fn); setTimeout(() => fn(snap(c)), LAT); return () => subs.get(c).delete(fn); }
  }; }};
  const user = {id:async () => "u1", name:async () => "Тестер", me:async () => ({id:"u1", name:"Тестер"}), can:async () => true, profiles:async ids => Object.fromEntries([].concat(ids).map(i => [i, {id:i, name:"Тестер"}])), search:async () => []};
  window.claude = {use:async name => name === "db" ? db : name === "user" ? user : null};
})();`;
const T = (p, f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn, st = window.__studio; return (new Function("S", "fn", "a", "st", f))(S, fn, a, st); }, [f, a]);
const drained = (p, ms = 20000) => p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: ms}).catch(() => {});
const noTour = p => p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
const watch = (p, tag) => { p.on("pageerror", e => errs.push(tag + " PE " + e.message)); p.on("console", m => m.type() === "error" && !/ERR_FAILED|net::|fonts\.|Failed to load resource|fetch fail|403|404|503/.test(m.text()) && errs.push(tag + " " + m.text())); return p; };

(async () => {
  const br = await chromium.launch();
  /* ======================= власний сервер ======================= */
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-q-"));
    const app = createApp({dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off"}, log: {log() {}, error() {}}});
    await app.init(); await new Promise(r => app.server.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + app.server.address().port;
    const req = async (method, p, body, cookie) => { const r = await fetch(base + "/api/" + p, {method, headers: {"Content-Type": "application/json", origin: base, ...(cookie ? {Cookie: cookie} : {})}, body: body ? JSON.stringify(body) : undefined}); const sc = r.headers.get("set-cookie"); let j = null; try { j = await r.json(); } catch (e) {} return {status: r.status, json: j, cookie: sc ? sc.split(";")[0] : null}; };
    const adm = (await req("POST", "auth/setup", {login: "admin", name: "Адмін", password: "Adm1n-Pass!"})).cookie;
    await req("POST", "admin/users", {login: "bob", name: "Боб", password: "Bob-Pass-123", role: "editor", access: "all"}, adm);
    const bob = (await req("POST", "auth/login", {login: "bob", password: "Bob-Pass-123"})).cookie;
    const page = async (cookie, clock) => {
      const ctx = await br.newContext({viewport: {width: 1280, height: 800}}); const [k, v] = cookie.split("=");
      await ctx.addCookies([{name: k, value: v, url: base}]); await ctx.route(/fonts\.g/, r => r.abort());
      await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} });
      const p = watch(await ctx.newPage(), "srv"); if(clock) await p.clock.install();
      await p.goto(base + "/"); await p.waitForSelector("#home:not([hidden])"); await p.waitForFunction(() => window.__studio.ST.ready, null, {timeout: 10000});
      p.ctx = ctx; return p;
    };
    const open = async (p, pid) => { await p.evaluate(pid => { location.hash = "#p-" + pid; }, pid); await p.waitForSelector("#editor:not([hidden])"); await p.waitForFunction(() => window.__studio.S.loaded && window.__studio.S.loaded.n && window.__studio.S.loaded.e, null, {timeout: 10000}); await noTour(p); };
    const newProject = async (p, name) => { await p.click("#hNew"); await p.fill("#npName", name); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await noTour(p); await drained(p); return T(p, "return S.pid"); };
    const store = app.store, nodes = pid => store.list(`projects/${pid}/nodes`), edges = pid => store.list(`projects/${pid}/edges`);

    // 1) офлайн-черга вкладки не підхоплює сама себе щохвилини (раніше подвоювалася кожні 60 с)
    {
      const A = await page(adm, true); const pid = await newProject(A, "Черга");
      await T(A, `fn.commit([{k:"n", id:"x", data:{type:"process", text:"x", x:0, y:0, w:200, h:80}}])`); await drained(A);
      for(let i = 0; i < 100 && !store.get(`projects/${pid}/nodes`, "x"); i++) await wait(100);
      const pre = await T(A, `return {p:st.pending, x:S.allNodes.has("x"), ro:S.ro, ready:st.ST.ready}`); if(!pre.x || pre.p) console.log("· стан перед перевіркою:", JSON.stringify(pre), !!store.get(`projects/${pid}/nodes`, "x"));
      let failW = true, sent = 0;
      await A.ctx.route(/\/api\/(db|batch)/, r => { if(r.request().method() === "GET") return r.continue(); if(failW) return r.fulfill({status: 503, body: "{}"}); if(/\/nodes\/x$/.test(r.request().url())) sent++; return r.continue(); });
      for(let i = 1; i <= 3; i++) await T(A, `fn.commit([{k:"n", id:"x", data:{...S.allNodes.get("x"), x:a[0] * 100}}])`, i);
      await T(A, "fn.flushLog()"); // запис журналу теж стоїть у черзі: фіксуємо його одразу, щоб рахунок не залежав від таймера
      const q = () => A.evaluate(() => { let n = 0, all = 0; for(let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if(k.startsWith("studio-outbox-v2:")) for(const it of JSON.parse(localStorage.getItem(k)).items){ all++; if(/\/nodes\/x$/.test(it.key || "")) n++; } } return {pending: window.__studio.pending, x: n, all}; });
      await A.waitForTimeout(400); const s0 = await q();
      await A.clock.fastForward(61000); await A.clock.fastForward(61000); await A.waitForTimeout(600);
      const s2 = await q();
      ok(s0.x === 3 && s2.x === 3 && s2.pending === s0.pending && s2.all === s0.all, `офлайн-черга не дублюється через 2 хв (pending ${s0.pending}→${s2.pending}, правок блока в браузері ${s0.x}→${s2.x})`);
      failW = false; await A.evaluate(() => window.dispatchEvent(new Event("online"))); await drained(A, 30000); await A.waitForTimeout(300);
      ok(sent === 3 && store.get(`projects/${pid}/nodes`, "x").x === 300, `після відновлення зв'язку надіслано рівно 3 записи блока (${sent}), x = ${store.get(`projects/${pid}/nodes`, "x").x}`);
      await A.ctx.close();
    }
    // 2) проєкт, створений з одним невдалим запитом: блоки не випереджають сам проєкт
    {
      const A = await page(adm); let first = 0;
      await A.ctx.route(/\/api\/batch$/, r => first++ === 0 ? r.abort("connectionreset") : r.continue());
      await A.click("#hNew"); await A.fill("#npName", "Нестабільний зв'язок"); await A.click("#npGo"); await A.waitForSelector("#editor:not([hidden])"); await noTour(A);
      const pid = await T(A, "return S.pid");
      for(let i = 0; i < 5; i++){ await T(A, `fn.commit([{k:"n", id:"off" + a[0], data:{type:"process", text:"Блок " + a[0], x:a[0]*250, y:0, w:200, h:80}}])`, i); await wait(60); }
      await T(A, `fn.commit([{k:"e", id:"eoff", data:{from:"off0", to:"off1", route:"elbow", arrow:"end"}}])`);
      await drained(A, 30000); await wait(800);
      const we = await T(A, "return st.writeErrors.length");
      ok(/Збережено/.test(await A.textContent("#eStatus")), "статус після збереження: «Збережено»");
      ok(!!store.get("projects", pid) && nodes(pid).length === 5 && edges(pid).length === 1 && we === 0, `створення проєкту з повтором: на сервері ${nodes(pid).length} блоків і ${edges(pid).length} стрілка, відхилень ${we}`);
      await A.ctx.close();
    }
    // 3) стрілка, яку сервер пропустив (кінець уже видалили), не лишається «фантомом»; 4) зсув 20 блоків — один пакет
    {
      const A = await page(adm); const pid = await newProject(A, "Фантоми");
      await T(A, `fn.commit(Array.from({length:20}, (_, i) => ({k:"n", id:"m" + i, data:{type:"process", text:"M" + i, x:(i%5)*240, y:Math.floor(i/5)*120, w:200, h:80}})))`); await drained(A);
      let batches = 0, patches = 0; A.on("request", r => { if(r.method() === "POST" && r.url().endsWith("/api/batch")) batches++; if(r.method() === "PATCH") patches++; });
      await T(A, `fn.selectOnly(Array.from({length:20}, (_, i) => "m" + i)); for(let i = 0; i < 5; i++) fn.nudge(8, 0)`); await drained(A); await wait(200);
      ok(batches === 5 && patches === 0 && store.get(`projects/${pid}/nodes`, "m0").x === 40, `зсув 20 блоків 5 разів = ${batches} пакетів, ${patches} окремих PATCH`);
      await A.ctx.route(/\/api\/batch$/, async r => { await wait(600); r.continue(); });
      await T(A, `fn.commit([{k:"e", id:"ph", data:{from:"m0", to:"m1", route:"elbow"}}, {k:"n", id:"m20", data:{type:"process", text:"новий", x:0, y:600, w:200, h:80}}])`);
      await wait(150); await req("DELETE", `db/projects/${pid}/nodes/m1`, undefined, adm);
      await drained(A); await wait(2000);
      ok(!store.get(`projects/${pid}/edges`, "ph") && !(await T(A, `return S.allEdges.has("ph")`)), "стрілка, яку сервер пропустив, зникає з екрана");
      await A.ctx.close();
    }
    // 5) вкладення блока, видаленого щойно, не прибирається: orphanAt ставить і редактор; Ctrl+Z повертає блок із вкладенням
    {
      const A = await page(adm), B = await page(bob); const pid = await newProject(A, "Вкладення");
      await T(A, `fn.commit([{k:"n", id:"k", data:{type:"process", text:"Скрін", x:0, y:0, w:200, h:80}}])`); await drained(A);
      await A.evaluate(async () => { const c = document.createElement("canvas"); c.width = 40; c.height = 30; const b = await new Promise(r => c.toBlob(r, "image/png")); await window.__studio.fn.attachFiles("k", [new File([b], "скрін.png", {type: "image/png"})]); });
      await drained(A); const [fid] = store.list(`projects/${pid}/files`).map(d => d.id);
      store.update(`projects/${pid}/files`, fid, {at: Date.now() - 8 * 864e5}, {by: "x"}); // файл завантажили 8 днів тому
      await T(A, `fn.selectOnly(["k"]); fn.deleteSel()`); await drained(A);
      await open(B, pid); await wait(1500); await drained(B);
      const f1 = store.get(`projects/${pid}/files`, fid), we = await T(B, "return st.writeErrors.length");
      ok(!!f1 && typeof f1.orphanAt === "number" && we === 0, "відкриття проєкту позначає вкладення видаленого блока (orphanAt), а не видаляє його");
      await T(A, `fn.undo()`); await drained(A); await wait(300);
      ok(!!store.get(`projects/${pid}/nodes`, "k") && store.list(`projects/${pid}/files`).length === 1, "після Ctrl+Z блок повернувся з вкладенням");
      await B.evaluate(() => { location.hash = ""; }); await B.waitForSelector("#home:not([hidden])"); await open(B, pid); await wait(1200); await drained(B);
      ok(store.get(`projects/${pid}/files`, fid).orphanAt === undefined, "блок повернувся — позначку orphanAt знято");
      // версія: частинами, опис — маленький
      await T(A, `fn.saveVersion("Перша")`); await drained(A);
      const vs = store.list(`projects/${pid}/versions`).map(d => d.data);
      ok(vs.length === 1 && vs[0].chunks >= 1 && !vs[0].nodes && store.count(`projects/${pid}/verdata`) === vs[0].chunks, "версія на сервері: опис без знімка + частини verdata");
      await A.ctx.close(); await B.ctx.close();
    }
    // 5b) знімок, що прийшов під час запису, не показується повторно раніше за відлуння цього запису: щойно вставлений блок не зникає й лишається виділеним
    {
      const A = await page(adm); const pid = await newProject(A, "Повтор знімка"); let bad = 0;
      for(let t = 0; t < 3; t++){
        await A.ctx.route(new RegExp("/nodes/rb" + t + "$"), async r => { await wait(150); r.continue(); });
        const r = await T(A, `const t = a[0], mk = id => ({type:"process", text:id, x:t*250, y:0, w:200, h:80}); fn.commit([{k:"n", id:"ra" + t, data:mk("ra" + t)}]); fn.commit([{k:"n", id:"rb" + t, data:{...mk("rb" + t), y:200}}]); S.sel.add("rb" + t);
          return new Promise(res => { let miss = 0; const t0 = performance.now(); const f = () => { if(!S.allNodes.has("rb" + t)) miss++; if(performance.now() - t0 < 800) setTimeout(f, 0); else res({miss, sel:S.sel.has("rb" + t)}); }; f(); })`, t);
        if(r.miss || !r.sel) bad++;
      }
      ok(bad === 0, `щойно вставлений блок не зникає після відповіді сервера і лишається виділеним (збоїв ${bad} з 3)`);
      // журнал на сервері: підрізаються лише окремі записи log, а не записи, перенесені з claude.ai одним документом logring
      const e = {}; for(let i = 0; i < 200; i++) e["lr" + i] = {by:null, at:Date.now() - 864e5 - i * 60000, add:1, del:0, mod:0};
      store.set(`projects/${pid}/logring`, "ring", {e}, {by:"x"});
      for(let i = 0; i < 160; i++) store.set(`projects/${pid}/log`, "lg" + i, {by:"x", at:Date.now() - 3600e3 - i * 1000, add:1, del:0, mod:0}, {by:"x"});
      await A.evaluate(() => { location.hash = ""; }); await A.waitForSelector("#home:not([hidden])"); await open(A, pid); await wait(500);
      let dels = 0; A.on("request", r => { if(r.method() === "DELETE" && /\/log\/lr/.test(r.url())) dels++; if(r.method() === "POST" && /\/batch$/.test(r.url()) && /\/log\/lr/.test(r.postData() || "")) dels++; });
      for(let i = 0; i < 2; i++){ await T(A, `fn.logChange([{k:"n", before:null, after:{}}]); fn.flushLog();`); await drained(A); await wait(300); }
      ok(dels === 0 && store.count(`projects/${pid}/log`) <= 122 && store.count(`projects/${pid}/log`) >= 118, `журнал на сервері: записи logring не видаляються по одному (${dels} запитів), окремих записів log ${store.count(`projects/${pid}/log`)}`);
      await A.ctx.close();
    }
    await app.close();
  }

  /* ======================= claude.ai (локальне сховище) =======================
     Сторінки віддаються з http://studio.test/ (route), а не file://: у Chromium вкладки file:// інколи не мають спільного localStorage */
  const local = async (n = 1, url = PATHS.artifact, ctx0) => {
    const ctx = ctx0 || await br.newContext({viewport: {width: 1360, height: 860}});
    if(!ctx0){ await ctx.route(/^http:\/\/studio\.test\//, r => r.fulfill({contentType: "text/html; charset=utf-8", body: fs.readFileSync(decodeURIComponent(new URL(r.request().url()).pathname.slice(1)))})); await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)})); await ctx.route(/fonts\.g/, r => r.abort()); await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} }); }
    const ps = []; for(let i = 0; i < n; i++){ const p = watch(await ctx.newPage(), "loc"); await p.goto("http://studio.test/" + encodeURIComponent(url)); await p.waitForSelector("#home:not([hidden])"); ps.push(p); }
    return {ctx, ps};
  };
  const lnew = async (p, name) => { await p.click("#hNew"); await p.fill("#npName", name); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await noTour(p); return T(p, "return S.pid"); };
  const lopen = async (p, pid) => { await p.evaluate(pid => { location.hash = "#p-" + pid; }, pid); await p.waitForSelector("#editor:not([hidden])"); await p.waitForFunction(() => window.__studio.S.loaded && window.__studio.S.loaded.n && window.__studio.S.loaded.e); await noTour(p); };
  const LS = p => p.evaluate(() => JSON.parse(localStorage.getItem("studio-schem-local-v2") || "{}"));
  // localStorage синхронізується між процесами вкладок не миттєво: чекаємо, доки інша вкладка побачить новий проєкт
  const sees = (p, pid) => p.waitForFunction(pid => (localStorage.getItem("studio-schem-local-v2") || "").includes('"' + pid + '"'), pid, {timeout: 10000}).catch(() => console.log("· вкладка не побачила проєкт у сховищі"));
  // 6) квота 5000 документів: відхилене не лишається на екрані, банер і статус попереджають
  {
    const {ctx, ps:[p]} = await local(); const pid = await lnew(p, "Квота");
    await p.evaluate(async () => { const c = window.__studio.DB.collection("projects/pother/nodes"); const ps = []; for(let i = 0; i < 4980; i++) ps.push(c.doc("x" + i).set({type:"process", text:"x", x:0, y:0, w:10, h:10})); await Promise.all(ps); });
    await T(p, `const ops = []; for(let i = 0; i < 15; i++) ops.push({k:"n", id:"q" + i, data:{type:"process", text:"Q" + i, x:i*240, y:0, w:200, h:80}}); for(let i = 0; i < 14; i++) ops.push({k:"e", id:"qe" + i, data:{from:"q" + i, to:"q" + (i+1)}}); fn.commit(ops);`);
    await drained(p, 30000); await wait(800);
    const d = await LS(p), stored = Object.keys(d[`projects/${pid}/edges`] || {}).length;
    const ui = await T(p, `return {e:S.allEdges.size, ban:(document.querySelector("#banner:not([hidden])") || {}).dataset?.kind || "", st:document.querySelector("#eStatus").textContent}`);
    ok(ui.e === stored && stored < 14, `після відмови сховища на полотні лише збережені стрілки (${ui.e} з ${stored} збережених)`);
    ok(ui.ban === "quota" && /Частину змін не збережено/.test(ui.st), `банер квоти і статус «${ui.st}»`);
    await p.click('#banner button:has-text("Зрозуміло")'); await wait(100);
    ok(!/Частину/.test(await p.textContent("#eStatus")), "після «Зрозуміло» статус знову звичайний");
    await ctx.close();
  }
  // 7) остаточне видалення: жодних документів проєкту (і verdata), запізнілі записи не воскрешають їх
  {
    const {ctx, ps:[p]} = await local(); const pid = await lnew(p, "Видалити");
    await T(p, `const ops = []; for(let i = 0; i < 300; i++) ops.push({k:"n", id:"n" + i, data:{type:"process", text:"Крок " + i + " ".repeat(300), x:i*10, y:0, w:200, h:80}}); fn.commit(ops); fn.saveVersion("v1"); fn.logChange([{k:"n", before:null, after:{}}]); fn.flushLog();`);
    await drained(p);
    const before = Object.keys(await LS(p)).filter(c => c.startsWith(`projects/${pid}/verdata`)).length;
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    // запізнілий запис у проєкт, що вже видаляється (напр. з іншої частини черги), не повинен його воскресити
    await p.evaluate(async pid => { const {S, fn} = window.__studio; S.projects.delete(pid); const pr = fn.purgeProject(pid); fn.enqueueOp({op:"set", col:`projects/${pid}/nodes`, id:"late", data:{type:"process", text:"пізно", x:0, y:0, w:10, h:10}}); await pr; }, pid);
    await drained(p); await wait(300);
    const d = await LS(p), left = Object.entries(d).filter(([c]) => c.startsWith(`projects/${pid}/`)).reduce((s, [, v]) => s + Object.keys(v).length, 0);
    ok(before === 1 && left === 0 && !(d.projects || {})[pid], `остаточне видалення прибирає всі документи проєкту (лишилось ${left}, verdata до: ${before})`);
    await ctx.close();
  }
  // 8) дві вкладки локального режиму не затирають зміни одна одної
  {
    const {ctx, ps:[a, b]} = await local(2); const pid = await lnew(a, "Дві вкладки"); await wait(400); await sees(b, pid); await lopen(b, pid);
    const mk = `const pfx = a[0]; return new Promise(res => { let i = 0; const t = setInterval(() => { fn.commit([{k:"n", id:pfx + i, data:{type:"process", text:pfx + i, x:i*10, y:pfx === "A" ? 0 : 300, w:200, h:80}}]); if(++i >= 40){ clearInterval(t); res(); } }, 15); })`;
    await Promise.all([T(a, mk, "A"), T(b, mk, "B")]); await wait(1500);
    const ids = Object.keys((await LS(a))[`projects/${pid}/nodes`] || {});
    const sa = await T(a, `return [...S.allNodes.keys()].filter(k => /^[AB]/.test(k)).length`), sb = await T(b, `return [...S.allNodes.keys()].filter(k => /^[AB]/.test(k)).length`);
    ok(ids.filter(x => x[0] === "A").length === 40 && ids.filter(x => x[0] === "B").length === 40 && sa === 80 && sb === 80, `дві вкладки: збережено A ${ids.filter(x => x[0] === "A").length}/B ${ids.filter(x => x[0] === "B").length}, бачать ${sa}/${sb}`);
    // свідоме видалення в іншій вкладці не повертається як «затерте»
    await T(a, `fn.commit([{k:"n", id:"A0", data:null}])`); await wait(600);
    ok(!((await LS(b))[`projects/${pid}/nodes`] || {}).A0 && !(await T(b, `return S.allNodes.has("A0")`)), "видалення в одній вкладці не воскрешає блок з іншої");
    await ctx.close();
  }
  // 9) журнал: старі окремі записи зливаються в один документ logring/ring
  {
    const {ctx, ps:[p]} = await local(); const pid = await lnew(p, "Журнал"); await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    await p.evaluate(async pid => { const c = window.__studio.DB.collection(`projects/${pid}/log`); for(let i = 0; i < 12; i++) await c.doc("lold" + i).set({by:null, at:Date.now() - i * 1000, add:1, del:0, mod:0}); }, pid);
    await lopen(p, pid); await wait(300);
    await T(p, `fn.logChange([{k:"n", before:null, after:{}}]); fn.flushLog();`); await drained(p); await wait(300);
    const d = await LS(p), legacy = Object.keys(d[`projects/${pid}/log`] || {}).length, ring = Object.keys(((d[`projects/${pid}/logring`] || {}).ring || {}).e || {}).length;
    ok(legacy === 0 && ring === 13 && await T(p, "return S.log.length") === 13, `журнал: окремих записів ${legacy}, у ring ${ring}`);
    await ctx.close();
  }
  // 10) імпорт файлу експорту: не вміщається — нічого не записано і названо нестачу; вміщається — кожен проєкт повністю
  {
    const big = {}, small = {};
    for(const pid of ["pA", "pB"]){ const n = {}, e = {}; for(let i = 0; i < 2600; i++){ n["n" + i] = {type:"process", text:"Крок " + i, x:i*10, y:0, w:200, h:80}; if(i) e["e" + i] = {from:"n" + (i-1), to:"n" + i}; } big[pid] = {project:{name:"Імпорт " + pid, createdAt:1, updatedAt:1}, nodes:n, edges:e}; }
    for(const pid of ["sA", "sB"]) small[pid] = {project:{name:"Малий " + pid, createdAt:1, updatedAt:1}, nodes:{a:{type:"process", text:"a", x:0, y:0, w:200, h:80}, b:{type:"process", text:"b", x:300, y:0, w:200, h:80}}, edges:{e:{from:"a", to:"b"}}, files:{f1:{name:"x.png"}}};
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-imp-")), fBig = path.join(tmp, "big.json"), fSmall = path.join(tmp, "small.json");
    fs.writeFileSync(fBig, JSON.stringify({kind:"studio-export", version:2, projects:big})); fs.writeFileSync(fSmall, JSON.stringify({kind:"studio-export", version:2, projects:small}));
    const {ctx, ps:[p]} = await local();
    const imp = async f => { await p.click(".settingsBtn >> visible=true"); await p.click("[data-stab=transfer]"); await p.waitForSelector("#trIn"); const [fc] = await Promise.all([p.waitForEvent("filechooser"), p.click("#trIn")]); await fc.setFiles(f);
      await p.waitForFunction(() => /Імпортовано|Не вистачає|Не вдалося|Пропущено|Нових/.test(document.querySelector("#trMsg").textContent), null, {timeout: 60000}).catch(() => {}); await drained(p); const m = await p.textContent("#trMsg"); await p.keyboard.press("Escape"); return m; };
    const m1 = await imp(fBig), d1 = await LS(p);
    ok(/Не вистачає місця: потрібно 10400/.test(m1) && !d1["projects/pA/nodes"] && !(d1.projects || {}).pA, "завеликий імпорт: нічого не записано, названо нестачу документів");
    const m2 = await imp(fSmall), d2 = await LS(p);
    ok(/Імпортовано: «Малий sA», «Малий sB»/.test(m2) && /Вкладення \(2\) не переносяться/.test(m2) && Object.keys(d2["projects/sA/edges"] || {}).length === 1 && Object.keys(d2["projects/sB/nodes"] || {}).length === 2, "імпорт по проєктах: повідомлення по кожному, вкладення названо");
    await ctx.close();
  }
  // 10b) проєкт, остаточно видалений у цій вкладці, можна повернути імпортом файлу експорту
  {
    const {ctx, ps:[p]} = await local(); const pid = await lnew(p, "Повернути");
    await T(p, `fn.commit([{k:"n", id:"a", data:{type:"process", text:"a", x:0, y:0, w:200, h:80}}])`); await drained(p); await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "e2e-ri-")), "e.json"); fs.writeFileSync(f, JSON.stringify({kind:"studio-export", version:2, projects:{[pid]:{project:{name:"Повернути", createdAt:1, updatedAt:1}, nodes:{a:{type:"process", text:"a", x:0, y:0, w:200, h:80}}, edges:{}}}}));
    await p.evaluate(async pid => { const {S, fn} = window.__studio; S.projects.delete(pid); await fn.purgeProject(pid); }, pid); await drained(p);
    await p.click(".settingsBtn >> visible=true"); await p.click("[data-stab=transfer]"); await p.waitForSelector("#trIn");
    const [fc] = await Promise.all([p.waitForEvent("filechooser"), p.click("#trIn")]); await fc.setFiles(f);
    await p.waitForFunction(() => /Імпортовано|Не вдалося|Нових/.test(document.querySelector("#trMsg").textContent), null, {timeout: 20000}).catch(() => {}); await drained(p); await wait(300);
    const d = await LS(p);
    ok(!!(d.projects || {})[pid] && !!(d[`projects/${pid}/nodes`] || {}).a, "остаточно видалений проєкт повертається імпортом файлу експорту");
    await ctx.close();
  }
  // 11) черга зберігається в браузері й під час безперервного потоку записів (throttle, а не debounce)
  {
    const ctx = await br.newContext(); await ctx.route(/dagre|fonts\.g/, r => r.abort()); await ctx.addInitScript(mockClaude(3)); await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} });
    const p = watch(await ctx.newPage(), "mock"); await p.goto("file://" + PATHS.artifact); await p.waitForSelector("#home:not([hidden])"); await lnew(p, "Потік"); await drained(p);
    const r = await p.evaluate(async () => { const st = window.__studio, ws = []; const oset = Storage.prototype.setItem; Storage.prototype.setItem = function(k, v){ if(String(k).startsWith("studio-outbox")) ws.push(performance.now()); return oset.call(this, k, v); };
      const ops = []; for(let i = 0; i < 1500; i++) ops.push({k:"n", id:"q" + i, data:{type:"process", text:"x" + i, x:i*10, y:0, w:200, h:80}});
      const t0 = performance.now(); st.fn.commit(ops); while(st.pending > 0) await new Promise(r => setTimeout(r, 20)); const t1 = performance.now(); Storage.prototype.setItem = oset;
      let gap = 0; for(let i = 1; i < ws.length; i++) gap = Math.max(gap, ws[i] - ws[i-1]); return {drain:t1 - t0, n:ws.length, first:ws[0] - t0, gap}; });
    ok(r.drain > 1500 && r.first < 1000 && r.gap < 1000, `черга записується щонайменше раз на секунду під час потоку (${r.n} записів за ${Math.round(r.drain)} мс, найбільша пауза ${Math.round(r.gap)} мс)`);
    await ctx.close();
  }
  // 12) стара й нова версії студії в сусідніх вкладках над тією самою базою
  {
    const prev = path.join(path.dirname(PATHS.artifact), "artifact.prev.html");
    if(!fs.existsSync(prev)) console.log("· пропущено перевірку сумісності: немає dist/artifact.prev.html (збірка попередньої версії)");
    else {
      const {ctx, ps:[nw]} = await local(1); const {ps:[old]} = await local(1, prev, ctx);
      const pid = await lnew(nw, "Сумісність"); await drained(nw); await wait(400); await sees(old, pid); await lopen(old, pid);
      await old.waitForFunction(pid => window.__studio.S.projects.has(pid) && !window.__studio.S.missing, pid, {timeout: 5000}).catch(() => console.log("· стара вкладка не побачила проєкт"));
      const burst = async (p, i) => { await T(p, `fn.commit([{k:"n", id:"b" + a[0], data:{type:"process", text:"Б" + a[0], x:a[0]*230, y:0, w:200, h:80}}]); fn.flushLog();`, i); await drained(p); await wait(500); };
      for(let i = 0; i < 20; i++) await burst(i % 2 ? old : nw, i);
      await drained(nw); await drained(old); await wait(500);
      const ids = await T(nw, `return S.log.map(l => l.id)`);
      ok(ids.length === 20 && new Set(ids).size === 20, `нова вкладка: в історії кожен з 20 записів рівно раз (${ids.length})`);
      // (стара версія локального сховища пише всю базу «останній перемагає»: одночасні записи двох вкладок вона може затерти, тому — по черзі)
      await T(old, `fn.saveVersion("Стара")`); await drained(old); await wait(500); await T(nw, `fn.saveVersion("Нова")`); await drained(nw); await wait(500);
      const hOld = await old.evaluate(() => { const {S} = window.__studio; return S.log.map(l => [l.at, l.add + l.mod + l.del]); });
      ok(hOld.every(([at, n]) => typeof at === "number" && at > 0 && n > 0), "стара вкладка: жодного порожнього чи NaN рядка історії");
      const rOld = await old.evaluate(async () => { const {S, fn} = window.__studio; const v = S.versions.find(x => x.name === "Нова"); if(!v) return -1; const d = await fn.versionData({...v, _data:undefined}); return Object.keys(d.nodes).length; });
      const rNew = await nw.evaluate(async () => { const {S, fn} = window.__studio; const v = S.versions.find(x => x.name === "Стара"); if(!v) return -1; const d = await fn.versionData({...v, _data:undefined}); return Object.keys(d.nodes).length; });
      ok(rOld === 20 && rNew === 20, `версію з однієї вкладки читає інша (стара читає нову: ${rOld}, нова стару: ${rNew})`);
      await old.close(); await burst(nw, 20); await drained(nw); await wait(300);
      const d = await LS(nw);
      ok(Object.keys(d[`projects/${pid}/log`] || {}).length === 0 && Object.keys(((d[`projects/${pid}/logring`] || {}).ring || {}).e || {}).length === 21, "після закриття старої вкладки журнал — один документ ring");
      await ctx.close();
    }
  }
  console.log("помилки:", errs.length ? errs : "немає");
  await br.close(); process.exit(fail || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

// Регресії швидкодії клієнта (пакет B5): сітка проєктів, накладання черги, велике виділення, пошук блока під курсором,
// порядок малювання, нумерація, перетягування з напрямними, завантаження без сторонніх серверів, панель властивостей,
// перенесення тексту, звільнення пам'яті, мінікарта, експорт, присутність і шрифти власного сервера. node tests/e2e/perf-e2e.js
const fs = require("fs"), path = require("path"), os = require("os");
const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
let fail = 0; const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const br = await chromium.launch(); const errs = [];
  async function launch(opts = {}) {
    const ctx = await br.newContext({viewport: {width: 1360, height: 860}});
    await ctx.route(/dagre/, async r => { if (opts.dagreFail) return r.abort(); if (opts.dagreDelay) await wait(opts.dagreDelay); r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}); });
    await ctx.route(/fonts\.g/, async r => { if (opts.fontsDelay) await wait(opts.fontsDelay); r.abort(); });
    await ctx.addInitScript(() => { try { localStorage.setItem("studio-tour-done", "1"); } catch (e) {} });
    const p = await ctx.newPage();
    p.on("pageerror", e => errs.push("PE " + e.message + " @ " + (e.stack || "").split("\n").slice(1, 3).join(" | ")));
    const t0 = Date.now(); await p.goto("file://" + PATHS.artifact, {waitUntil: "commit"});
    await p.waitForSelector("#home:not([hidden])"); const homeMs = Date.now() - t0;
    const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
    return {ctx, p, T, homeMs};
  }
  const newProject = async (p, name) => { await p.click("#hNew"); await p.fill("#npName", name); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(500); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove())); };
  const frame = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const grid = (n, cols = 20, extra = () => ({})) => Array.from({length: n}, (_, i) => ({k: "n", id: "g" + i, data: {type: "process", text: "Крок " + i, x: (i % cols) * 260, y: Math.floor(i / cols) * 140, w: 220, h: 84, ...extra(i)}}));

  // 1) завантаження: dagre і шрифти не блокують показ студії; упорядкування одразу після запуску чекає на модуль і спрацьовує
  {
    const {ctx, p, T, homeMs} = await launch({dagreDelay: 1500, fontsDelay: 2000});
    ok(homeMs < 1200, `сторінка проєктів з'являється за ${homeMs} мс попри повільні dagre (1,5 с) і шрифти (2 с)`);
    ok(!(await p.$("script[src*=dagre]")) || !(await p.evaluate(() => !!window.dagre)), "dagre не вбудовано тегом і ще не завантажено на старті");
    ok(await p.evaluate(() => [...document.querySelectorAll("link[rel=stylesheet]")].some(l => /fonts\.googleapis/.test(l.href))), "стилі шрифтів підключено зі скрипту");
    await newProject(p, "Розкладка");
    await T(`fn.commit([{k:"n", id:"a", data:{type:"process", text:"А", x:0, y:0, w:200, h:80}}, {k:"n", id:"b", data:{type:"process", text:"Б", x:0, y:0, w:200, h:80}}, {k:"e", id:"ab", data:{from:"a", to:"b", route:"elbow"}}])`);
    const had = await p.evaluate(() => !!window.dagre);
    await T(`fn.autoLayout("TB")`);
    await p.waitForFunction(() => { const S = window.__studio.S; return !S.layoutBusy && !S.anim && S.nodes.get("a").y !== S.nodes.get("b").y; }, null, {timeout: 8000}).then(() => ok(true, `упорядкування в першу секунду після запуску спрацювало (dagre на момент виклику ${had ? "вже був" : "ще вантажився"})`), () => ok(false, "упорядкування одразу після запуску не спрацювало"));
    await ctx.close();
  }
  {
    const {ctx, p, T} = await launch({dagreFail: true});
    await newProject(p, "Без dagre");
    await T(`fn.commit([{k:"n", id:"a", data:{type:"process", text:"А", x:0, y:0, w:200, h:80}}, {k:"n", id:"b", data:{type:"process", text:"Б", x:0, y:0, w:200, h:80}}])`);
    await T(`fn.autoLayout("TB")`);
    await p.waitForFunction(() => /модуль розкладки/.test(document.querySelector("#toast").textContent), null, {timeout: 8000}).then(() => ok(true, "недоступний dagre: повідомлення «Не вдалося завантажити модуль розкладки»"), () => ok(false, "немає повідомлення про недоступний модуль розкладки"));
    ok(await T(`return !S.layoutBusy`), "після невдалого завантаження упорядкування не «заклинило»");
    await ctx.close();
  }

  const {ctx, p, T} = await launch();
  // 2) мініатюри: один шлях на вид і колір, кеш на масив thumb; сітка карток оновлюється по одній
  {
    const r = await T(`const th = Array.from({length:220}, (_, k) => [(k % 15) * 300, Math.floor(k / 15) * 180, 220, 84, ["process","decision","terminal","question","text"][k % 5], k % 2 ? "" : "blue"]); th.push([0, 0, 4000, 900, "zone", "green"]);
      const s1 = fn.thumbSVG({thumb:th}), s2 = fn.thumbSVG({thumb:th}), s3 = fn.thumbSVG({thumb:th.slice()}); const d = new DOMParser().parseFromString(s1, "image/svg+xml");
      return {els:d.documentElement.children.length, same:s1 === s2, eq:s1 === s3, paths:d.querySelectorAll("path").length, rects:d.querySelectorAll("rect").length}`);
    ok(r.els <= 12 && r.rects === 1, `мініатюра 221 блока: ${r.els} елементів (${r.paths} шляхів + ${r.rects} зона) замість 221`);
    ok(r.same && r.eq, "мініатюра запам'ятовується й однакова для однакових даних");
    for (const n of ["Склад Черкаси", "Склад Київ", "Закупівлі"]) { await newProject(p, n); await p.click("#eHome").catch(() => T(`location.hash = ""`)); await p.waitForSelector("#home:not([hidden])"); }
    await p.waitForSelector("#hGrid .card[data-open]");
    await p.evaluate(() => { window.__c0 = [...document.querySelectorAll("#hGrid .card[data-open]")].find(c => /Склад Київ/.test(c.textContent)); });
    await p.fill("#hSearch", "склад"); await p.waitForTimeout(100);
    const kept = await p.evaluate(() => { const c = [...document.querySelectorAll("#hGrid .card[data-open]")].find(c => /Склад Київ/.test(c.textContent)); return {same:c === window.__c0, n:document.querySelectorAll("#hGrid .card[data-open]").length}; });
    ok(kept.same && kept.n === 2, `пошук не перебудовує сітку: картка лишилась тим самим елементом (${kept.n} картки)`);
    await p.fill("#hSearch", ""); await p.waitForTimeout(100);
    ok(await p.evaluate(() => getComputedStyle(document.querySelector("#hGrid .card[data-open]")).contentVisibility === "auto"), "картки поза екраном не малюються (content-visibility)");
  }
  // 3) накладання черги: той самий об'єкт для того самого базового документа й запису, базовий документ не змінюється
  {
    const r = await T(`const base = Object.freeze({type:"process", x:1, y:2, nested:Object.freeze({a:1})}), op = {op:"update", col:"c", id:"n", data:{x:5, nested:{b:2}}};
      const m1 = fn.pendingOverlay("c", new Map([["n", base]]), x => x, [op]).get("n"), m2 = fn.pendingOverlay("c", new Map([["n", base]]), x => x, [op]).get("n");
      const m3 = fn.pendingOverlay("c", new Map([["n", {...base}]]), x => x, [op]).get("n");
      return {same:m1 === m2, fresh:m1 !== m3, x:m1.x, nested:JSON.stringify(m1.nested), baseX:base.x}`);
    ok(r.same && r.fresh && r.x === 5 && r.nested === '{"a":1,"b":2}' && r.baseX === 1, "накладання update-запису запам'ятовується на базовий документ і не змінює його");
  }
  await newProject(p, "Велика");
  await T(`fn.commit(${JSON.stringify(grid(400))})`); await p.waitForFunction(() => window.__studio.pending === 0); await frame(p);
  // 4) велике виділення: один контур-шлях замість елемента на блок
  {
    await T(`fn.selectOnly([...S.nodes.keys()]); fn.renderNow();`);
    const r = await p.evaluate(() => ({rects: document.querySelectorAll("#gO rect").length, paths: document.querySelectorAll("#gO path").length}));
    ok(r.rects <= 6, `виділено 400 блоків: у накладках ${r.rects} rect і ${r.paths} path (не 400 рамок)`);
    await T(`fn.selectOnly(["g1"]); fn.renderNow();`);
    ok(await p.evaluate(() => [...document.querySelectorAll("#gO rect")].some(r => r.getAttribute("rx") && !r.dataset.part)), "один виділений блок — з округленою рамкою, як раніше");
    await T(`fn.selectOnly([])`);
  }
  // 5) пошук блока під курсором: верхній за z, серед рівних — пізніший; порядок малювання після зміни z і тексту
  {
    await T(`fn.commit([{k:"n", id:"lo", data:{type:"process", text:"низ", x:0, y:2000, w:200, h:100, z:5}}, {k:"n", id:"hi", data:{type:"process", text:"верх", x:50, y:2020, w:200, h:100}}, {k:"n", id:"hi2", data:{type:"process", text:"верх2", x:60, y:2030, w:200, h:100}}])`);
    ok(await T(`return fn.nodeAt(100, 2050)`) === "lo", "блок з більшим z перекриває пізніший");
    await T(`fn.commit([{k:"n", id:"lo", data:{...S.nodes.get("lo"), z:0}}])`);
    // за рівного z згори той, хто пізніше в порядку малювання (порядок вставки змінюється після знімка сховища — тому порівнюємо з ним)
    const top = await T(`const ord = fn.sortedNodes().map(x => x[0]).filter(id => ["lo","hi","hi2"].includes(id)); const hit = fn.nodeAt(100, 2050), last = ord[ord.length - 1]; const rest = ord.filter(id => id !== last); return {hit, last, skip:fn.nodeAt(100, 2050, new Set([last])), next:rest[rest.length - 1]}`);
    ok(top.hit === top.last, `за рівного z — блок, намальований останнім (${top.hit})`);
    ok(top.skip === top.next, "пропуск блока (skip) працює");
    const ord = await T(`const o1 = fn.sortedNodes().map(x => x[0]); fn.commit([{k:"n", id:"lo", data:{...S.nodes.get("lo"), text:"інший текст"}}]); const b = fn.sortedNodes().map(x => x[0]); fn.commit([{k:"n", id:"lo", data:{...S.nodes.get("lo"), z:9}}]); const c = fn.sortedNodes().map(x => x[0]); return {same:o1.join() === b.join(), last:c[c.length - 1]}`);
    ok(ord.same && ord.last === "lo", "порядок малювання: текст його не змінює, z — переносить блок нагору");
  }
  // 6) один змінений блок не переставляє решту шару
  {
    await T(`S.view = {x:20, y:20, k:1}; fn.renderNow();`);
    const r = await p.evaluate(async () => { const {S, fn} = window.__studio; const g = document.querySelector("#gN"); let moves = 0; const mo = new MutationObserver(m => { for (const x of m) moves += x.addedNodes.length + x.removedNodes.length; }); mo.observe(g, {childList: true}); const before = g.children[5]; fn.commit([{k: "n", id: "g2", data: {...S.nodes.get("g2"), text: "Новий текст"}}]); fn.renderNow(); await new Promise(r => setTimeout(r)); mo.disconnect(); return {moves, kept: g.contains(before)}; });
    ok(r.moves <= 2 && r.kept, `зміна одного блока: ${r.moves} вставок/вилучень у шарі блоків (не перестановка всіх наступних)`);
  }
  // 7) нумерація перераховується після зміни схеми, а не щокадру
  {
    await T(`fn.commit([{k:"e", id:"e01", data:{from:"g0", to:"g1", route:"elbow"}}]);`);
    const r = await T(`const p = S.projects.get(S.pid); S.projects.set(S.pid, {...p, numbering:true}); fn.renderNow(); const n1 = S.nums; fn.renderNow(); const same = S.nums === n1; fn.commit([{k:"e", id:"e12", data:{from:"g1", to:"g2", route:"elbow"}}]); fn.renderNow(); const changed = S.nums !== n1; S.projects.set(S.pid, {...p, numbering:false}); fn.renderNow(); return {same, changed, off:S.nums === null, n:n1 && n1.size}`);
    ok(r.same && r.changed && r.off && r.n > 0, "нумерація: без змін не перераховується, після нової стрілки — так, вимкнення прибирає номери");
  }
  // 8) перетягування: блоки не перемальовуються (зсув transform), напрямні до сусіда за x
  {
    await T(`S.view = {x:20, y:20, k:1}; fn.selectOnly([]); fn.renderNow();`);
    const box = await p.evaluate(() => { const r = document.querySelector('#gN [data-part=node][data-id="g21"]').getBoundingClientRect(); return {x: r.x + 30, y: r.y + 30}; });
    await p.mouse.move(box.x, box.y); await p.mouse.down();
    await p.evaluate(() => { window.__el = document.querySelector('#gN [data-part=node][data-id="g21"]'); });
    await p.mouse.move(box.x + 20, box.y + 40, {steps: 3}); await p.mouse.move(box.x + 3, box.y + 70, {steps: 3}); await frame(p);
    const mid = await p.evaluate(() => ({same: document.querySelector('#gN [data-part=node][data-id="g21"]') === window.__el, tr: window.__el.getAttribute("transform"), guides: window.__studio.S.guides.length}));
    await p.mouse.up(); await frame(p);
    const end = await T(`const n = S.nodes.get("g21"); return {x:n.x, y:n.y, tr:document.querySelector('#gN [data-part=node][data-id="g21"]').getAttribute("transform")}`);
    ok(mid.same && /translate/.test(mid.tr || ""), `під час перетягування блок той самий елемент зі зсувом (${mid.tr})`);
    ok(mid.guides > 0 && end.x === 260, `напрямна до сусіднього блока: x вирівняно до 260 (${end.x}), напрямних ${mid.guides}`);
    ok(!end.tr, "після відпускання зсув прибрано, блок намальовано на новому місці");
    await T(`fn.undo()`);
  }
  // 9) панель властивостей: чужа зміна іншого блока її не перебудовує; довгі списки огляду — по 20 і «Показати всі»
  {
    await T(`fn.selectOnly(["g5"])`); await frame(p);
    await p.evaluate(() => { window.__i0 = document.querySelector("#insp").firstElementChild; });
    await T(`fn.commit([{k:"n", id:"g6", data:{...S.nodes.get("g6"), text:"Змінено"}}]); fn.renderInspector();`);
    ok(await p.evaluate(() => document.querySelector("#insp").firstElementChild === window.__i0), "зміна іншого блока не перебудовує панель вибраного");
    await T(`fn.commit([{k:"n", id:"g5", data:{...S.nodes.get("g5"), text:"Сам блок"}}]); fn.renderInspector();`);
    ok(await p.evaluate(() => document.querySelector("#insp").firstElementChild !== window.__i0), "зміна вибраного блока панель оновлює");
    await T(`fn.commit(Array.from({length:30}, (_, i) => ({k:"n", id:"q" + i, data:{type:"question", text:"Питання " + i, x:i * 240, y:4000, w:220, h:84}}))); fn.selectOnly([]);`); await frame(p);
    const before = await p.evaluate(() => ({q: document.querySelectorAll("#insp .qitem").length, btn: [...document.querySelectorAll("#insp [data-showall]")].map(b => b.textContent)}));
    await p.click('#insp [data-showall="showAllQ"]'); await frame(p);
    const after = await p.evaluate(() => document.querySelectorAll("#insp .qitem").length);
    ok(before.q === 20 && before.btn.some(t => /Показати всі \(30\)/.test(t)) && after === 30, `питання в огляді: ${before.q} і «Показати всі (30)», після натискання — ${after}`);
    const box = await p.evaluate(() => { const r = document.querySelector("#svg").getBoundingClientRect(); return {x: r.x + r.width - 60, y: r.y + r.height - 60}; });
    await p.evaluate(() => { window.__i1 = document.querySelector("#insp").firstElementChild; });
    await p.keyboard.down("Space"); await p.mouse.move(box.x, box.y); await p.mouse.down(); await p.mouse.move(box.x - 40, box.y - 30, {steps: 4}); await p.mouse.up(); await p.keyboard.up("Space"); await frame(p);
    ok(await p.evaluate(() => document.querySelector("#insp").firstElementChild === window.__i1), "панорамування не перебудовує панель властивостей");
  }
  // 10) перенесення тексту: ширина рядка з ширин слів; довге слово ріжеться по символах
  {
    const r = await T(`fn.clearMeasureCaches(); const l1 = fn.linesOf("Перевірити документи й погодити з менеджером складу", 15, 500, 150), b = fn.linesOf("Надзвичайнодовжелезнеслово", 15, 500, 60), c = fn.linesOf("**Жирний** і звичайний текст, що переноситься", 15, 500, 120);
      return {a:l1, b, c:c.length}`);
    ok(r.a.length >= 3 && r.a.join(" ") === "Перевірити документи й погодити з менеджером складу", `звичайний текст: ${r.a.length} рядки без втрат (${r.a.join(" | ")})`);
    ok(r.b.length >= 3 && r.b.join("") === "Надзвичайнодовжелезнеслово", `довге слово розбито на ${r.b.length} частини`);
    ok(r.c >= 2, "форматований текст переноситься");
  }
  // 11) мінікарта: при панорамуванні шар блоків не перемальовується
  {
    await T(`document.querySelector("#mini").hidden = false; S.miniOn = true; S.view = {x:-1000, y:-500, k:1}; fn.renderNow();`); // видима область усередині схеми
    const r = await p.evaluate(() => { const {S, fn} = window.__studio; let n = 0; const f = CanvasRenderingContext2D.prototype.fillRect; CanvasRenderingContext2D.prototype.fillRect = function (...a) { n++; return f.apply(this, a); }; S.view.x -= 30; fn.drawMini(); S.view.x -= 30; fn.drawMini(); CanvasRenderingContext2D.prototype.fillRect = f; return n; });
    ok(r <= 4, `панорамування з мінікартою: ${r} заливок на 2 кадри (лише рамка видимої області)`);
    await T(`document.querySelector("#mini").hidden = true; S.miniOn = false;`);
  }
  // 12) експорт PNG: спершу повідомлення, полотно не більше 40 Мпікс
  {
    await T(`const ops = []; for(let i = 0; i < 1600; i++) ops.push({k:"n", id:"x" + i, data:{type:"process", text:"Б" + i, x:(i % 40) * 600, y:6000 + Math.floor(i / 40) * 600, w:220, h:84}}); fn.commit(ops);`);
    const r = await p.evaluate(async () => {
      const log = []; const ce = document.createElement.bind(document);
      const mo = new MutationObserver(() => { const t = document.querySelector("#toast"); if (!t.hidden && /Готуємо/.test(t.textContent)) log.push("toast"); }); mo.observe(document.querySelector("#toast"), {childList: true, subtree: true, characterData: true, attributes: true});
      document.createElement = (n, ...a) => { const el = ce(n, ...a); if (String(n).toLowerCase() === "canvas") { log.push("canvas"); const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width"); el.__w = 0; } return el; };
      let maxPx = 0; const tb = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (...a) { maxPx = Math.max(maxPx, this.width * this.height); return tb.apply(this, a); };
      await window.__studio.fn.exportPNG();
      document.createElement = ce; HTMLCanvasElement.prototype.toBlob = tb; mo.disconnect();
      return {first: log[0], maxPx};
    });
    ok(r.first === "toast", "експорт PNG: повідомлення «Готуємо зображення…» з'являється до початку роботи");
    ok(r.maxPx > 0 && r.maxPx <= 40e6, `полотно PNG великої схеми — ${(r.maxPx / 1e6).toFixed(1)} Мпікс (не більше 40)`);
  }
  // 13) закриття проєкту звільняє сцену й кеші
  {
    await p.click("#eHome").catch(() => T(`location.hash = ""`)); await p.waitForSelector("#home:not([hidden])");
    const r = await p.evaluate(() => document.querySelectorAll("#gN *, #gE *, #gZ *").length);
    ok(r === 0, `після закриття проєкту в прихованому редакторі ${r} елементів сцени`);
  }
  await ctx.close();

  // 14) власний сервер: шрифти без сторонніх хостів, присутність без перемальовування сцени, порядок документів знімка
  {
    const {createApp} = require(PATHS.app);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-e2e-"));
    const app = createApp({dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off", STUDIO_PASSWORD: "Perf-Pass-1", STUDIO_USER: "admin"}, log: {log() {}, error() {}}});
    await app.init(); await new Promise(r => app.server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
      const idx = await fetch(base + "/"); const csp = idx.headers.get("content-security-policy") || ""; const html = await idx.text();
      ok(!/googleapis|gstatic/.test(csp) && /font-src 'self'/.test(csp), "CSP сервера без сторонніх хостів шрифтів");
      ok(!/<script src=[^>]*dagre/.test(html) && !/<link[^>]*fonts\.googleapis/.test(html), "сторінка сервера не тягне dagre й шрифти тегами");
      const css = await fetch(base + "/vendor/fonts/fonts.css"); const ct = await css.text(); const f1 = /url\(([^)]+\.woff2)\)/.exec(ct);
      const w = f1 && await fetch(base + "/vendor/fonts/" + f1[1]);
      ok(css.status === 200 && /font-display:swap/.test(ct) && /Onest/.test(ct) && /JetBrains Mono/.test(ct) && w && w.status === 200 && w.headers.get("content-type") === "font/woff2", "власні копії Onest і JetBrains Mono (font/woff2, font-display:swap)");
      app.store.applyOps([{op: "set", col: "projects", id: "pp", data: {name: "Присутність", createdAt: 1, updatedAt: 1}}, ...["m", "b", "z", "a"].map((id, i) => ({op: "set", col: "projects/pp/nodes", id, data: {type: "process", text: id, x: i * 260, y: 0, w: 220, h: 84}}))], {by: "t"});
      const login = await fetch(base + "/api/auth/login", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({login: "admin", password: "Perf-Pass-1"})});
      const sid = login.headers.getSetCookie()[0].split(";")[0].split("=");
      const c2 = await br.newContext({viewport: {width: 1280, height: 800}}); await c2.addCookies([{name: sid[0], value: sid[1], url: base}]);
      await c2.addInitScript(() => { try { localStorage.setItem("studio-tour-done", "1"); } catch (e) {} });
      const q = await c2.newPage(); q.on("pageerror", e => errs.push("PE(srv) " + e.message));
      await q.goto(base + "/#p-pp"); await q.waitForFunction(() => window.__studio && window.__studio.S.nodes.size === 4 && document.querySelectorAll("#gN [data-part=node]").length === 4, null, {timeout: 15000});
      await wait(300);
      ok(await q.evaluate(() => getComputedStyle(document.body).fontFamily.includes("Onest") || [...document.querySelectorAll("link[rel=stylesheet]")].some(l => /vendor\/fonts\/fonts\.css/.test(l.href))), "сервер: шрифти підключено з vendor/fonts");
      ok((await q.evaluate(() => [...window.__studio.S.allNodes.keys()].join())) === "a,b,m,z", "знімок сервера: документи впорядковано за id");
      app.store.applyOps([{op: "set", col: "projects/pp/nodes", id: "c", data: {type: "process", text: "c", x: 0, y: 200, w: 220, h: 84}}], {by: "t"});
      await q.waitForFunction(() => window.__studio.S.allNodes.size === 5, null, {timeout: 5000}).catch(() => {});
      ok((await q.evaluate(() => [...window.__studio.S.allNodes.keys()].join())) === "a,b,c,m,z", "новий документ стає на своє місце за id");
      const http = require("http");
      const peer = await new Promise(res => { const req = http.get(base + "/api/stream", {headers: {cookie: sid.join("=")}}, r => { let buf = ""; r.on("data", d => { if (!r._cid) { buf += d; const m = /event: hello\ndata: (.*)\n/.exec(buf); if (m) { r._cid = JSON.parse(m[1]).cid; res(r); } } }); }); });
      const H = {cookie: sid.join("="), "content-type": "application/json", origin: base};
      await fetch(base + `/api/stream/${peer._cid}/room`, {method: "POST", headers: H, body: JSON.stringify({room: "p-pp"})}); await wait(400);
      await q.evaluate(() => { window.__studio.S.perf.render.length = 0; });
      for (let k = 0; k < 6; k++) { await fetch(base + `/api/stream/${peer._cid}/presence`, {method: "POST", headers: H, body: JSON.stringify({state: {x: 100 + k * 20, y: 100, sh: ""}})}); await wait(120); }
      await wait(300);
      const pr = await q.evaluate(() => ({renders: window.__studio.S.perf.render.length, peers: window.__studio.S.peers.length, cursor: [...document.querySelectorAll("#gO g[transform]")].some(g => /translate\(200 100\)/.test(g.getAttribute("transform")))}));
      ok(pr.peers > 0 && pr.cursor && pr.renders === 0, `курсор учасника малюється в накладках без перемальовування сцени (${pr.renders} кадрів сцени, учасників ${pr.peers}, курсор ${pr.cursor})`);
      peer.destroy(); await c2.close();
    } finally { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); }
  }
  // 15) знімок, що прийшов до нового запису, а обробляється (раз на кадр) уже після його завершення: запис накладається,
  //     щойно створений блок не зникає до відлуння і не випадає з виділення (сховище claude.ai з швидкою відповіддю й пізнім відлунням)
  {
    const ctx = await br.newContext({viewport: {width: 1360, height: 860}});
    await ctx.route(/dagre|fonts\.g/, r => r.abort());
    await ctx.addInitScript(() => { try { localStorage.setItem("studio-tour-done", "1"); } catch (e) {} });
    await ctx.addInitScript(() => {
      const data = {}, subs = new Map(); let ECHO = 5;
      const snap = c => { const docs = Object.entries(data[c] || {}).sort(([a], [b]) => a < b ? -1 : 1).map(([id, d]) => ({id, exists: true, data: () => d})); return {docs, size: docs.length, empty: !docs.length}; };
      const notify = c => setTimeout(() => (subs.get(c) || []).forEach(f => f(snap(c))), ECHO);
      const delay = f => new Promise((res, rej) => setTimeout(() => { try { res(f()); } catch (e) { rej(e); } }, 1));
      const merge = (b, p) => { const o = {...(b || {})}; for (const [k, v] of Object.entries(p)) { if (v && typeof v === "object" && !Array.isArray(v)) { if (v.__delete__ === true) { delete o[k]; continue; } o[k] = merge(o[k] && typeof o[k] === "object" ? o[k] : {}, v); } else o[k] = v; } return o; };
      window.__mock = {data, push: c => (subs.get(c) || []).forEach(f => f(snap(c))), set echo(v) { ECHO = v; }};
      const db = {collection(c) { return {
        doc(id) { return {
          set: d => delay(() => { (data[c] = data[c] || {})[id] = Object.freeze(JSON.parse(JSON.stringify(d))); notify(c); }),
          update: d => delay(() => { const cur = data[c] && data[c][id]; if (!cur) throw Object.assign(new Error("update: missing"), {code: "invalid_argument"}); data[c][id] = Object.freeze(merge(cur, JSON.parse(JSON.stringify(d)))); notify(c); }),
          delete: () => delay(() => { if (data[c]) delete data[c][id]; notify(c); }),
          get: () => delay(() => { const d = data[c] && data[c][id]; return {id, exists: !!d, data: () => d}; })
        }; },
        get: () => delay(() => snap(c)),
        onSnapshot(fn) { if (!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(fn); setTimeout(() => fn(snap(c)), 5); return () => subs.get(c).delete(fn); }
      }; }};
      const user = {id: async () => "u1", name: async () => "Т", me: async () => ({id: "u1", name: "Т"}), can: async () => true, profiles: async () => ({}), search: async () => []};
      window.claude = {use: async name => name === "db" ? db : name === "user" ? user : null};
    });
    const p = await ctx.newPage(); p.on("pageerror", e => errs.push("PE(race) " + e.message));
    await p.goto("file://" + PATHS.artifact); await p.waitForSelector("#home:not([hidden])");
    await newProject(p, "Гонка"); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
    await p.evaluate(() => window.__studio.fn.commit([{k: "n", id: "a0", data: {type: "process", text: "А", x: 0, y: 0, w: 200, h: 80}}]));
    await p.waitForFunction(() => window.__studio.pending === 0); await wait(100);
    let lost = 0;
    for (let i = 0; i < 5; i++) {
      const r = await p.evaluate(async i => {
        const {S, fn} = window.__studio, c = Object.keys(__mock.data).find(c => c.endsWith("/nodes")), id = "r" + i;
        await new Promise(r => requestAnimationFrame(r)); __mock.echo = 250; // відповідь на запис — швидка, відлуння — пізнє
        __mock.data[c].a0 = Object.freeze({...__mock.data[c].a0, text: "Інший " + i}); __mock.push(c); // хтось інший змінив блок
        fn.commit([{k: "n", id, data: {type: "process", text: "Новий", x: 300 + i * 10, y: 0, w: 200, h: 80}}]); fn.selectOnly([id]);
        const seen = []; for (let f = 0; f < 5; f++) { await new Promise(r => requestAnimationFrame(r)); seen.push(S.nodes.has(id) && S.sel.has(id)); }
        await new Promise(r => setTimeout(r, 320)); __mock.echo = 5;
        return seen.every(Boolean) && S.sel.has(id) && S.allNodes.get("a0").text === "Інший " + i;
      }, i);
      if (!r) lost++;
    }
    ok(lost === 0, `запис, що завершився раніше за обробку старшого знімка, не зникає з екрана й виділення (${lost} з 5 зникли)`);
    await ctx.close();
  }
  await br.close();
  ok(!errs.length, "без помилок сторінки" + (errs.length ? ": " + errs.slice(0, 3).join(" || ") : ""));
  console.log(fail ? `✗ ${fail} перевірок не пройшли` : "усе гаразд");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

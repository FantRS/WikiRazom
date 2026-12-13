// e2e збірки claude.ai зі «справжнім» спільним сховищем (імітація window.claude з затримкою 80 мс, межами й замороженими знімками):
// квота 5000 документів, update відсутнього документа, офлайн-черга через перезавантаження. node tests/e2e/claude-live-e2e.js
const fs = require("fs"); const PATHS = require("./paths"); const mock = require("./mock-claude");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
let fail = 0; const errs = [];
const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
const T = (p, f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn, st = window.__studio; return (new Function("S", "fn", "a", "st", f))(S, fn, a, st); }, [f, a]);
const drained = (p, ms = 15000) => p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: ms}).catch(() => {});
const watch = (p, tag) => { p.on("pageerror", e => errs.push(tag + " PE " + e.message)); return p; };
const LAT = 80;
// сторінка по http (як у claude.ai, а не file://): localStorage file:// у Chromium ненадійно переживає перезавантаження
const http = require("http");
const srv = http.createServer((q, r) => { r.writeHead(200, {"content-type": "text/html; charset=utf-8"}); r.end(fs.readFileSync(PATHS.artifact)); });

(async () => {
  await new Promise(r => srv.listen(0, "127.0.0.1", r)); const URL = `http://127.0.0.1:${srv.address().port}/artifact.html`;
  const br = await chromium.launch();
  const ctx = await br.newContext({viewport: {width: 1360, height: 860}});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  await ctx.addInitScript(() => { try { localStorage.setItem("studio-tour-done", "1"); } catch (e) {} });
  await ctx.addInitScript(mock({LAT, persist: "__mockdb"}));
  const open = async () => { const p = watch(await ctx.newPage(), "live"); await p.goto(URL); await p.waitForSelector("#home:not([hidden])"); return p; };
  let p = await open();
  await p.waitForFunction(() => window.__studio.S.me === "u1" && window.__studio.S.projLoaded, null, {timeout: 10000}).catch(() => {});
  ok(await p.evaluate(() => window.__studio.S.me === "u1" && window.__studio.S.projLoaded && !!window.__mock), "студія запустилася зі сховищем і користувачем claude.ai");
  await p.click("#hNew"); await p.fill("#npName", "Живе сховище"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
  await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
  const pid = await T(p, `return S.pid`);
  await T(p, `fn.commit([{k:"n", id:"a", data:{type:"process", text:"A", who:"", x:0, y:0, w:200, h:80}}, {k:"n", id:"b", data:{type:"process", text:"B", who:"", x:300, y:0, w:200, h:80}}, {k:"e", id:"e1", data:{from:"a", to:"b", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"}}])`);
  await drained(p);
  ok(await p.evaluate(pid => { const d = window.__mock.data; return !!(d[`projects/${pid}/nodes`] || {}).a && !!(d[`projects/${pid}/edges`] || {}).e1 && Object.isFrozen(d[`projects/${pid}/nodes`].a); }, pid), "записи дійшли до сховища (документи заморожені, як у claude.ai)");
  ok(await p.evaluate(() => window.__mock.maxInflight <= 4), "не більше 4 одночасних запитів до сховища");
  ok((await T(p, `return st.writeErrors.length`)) === 0, "жоден запис не відхилено");

  // 1) квота: сховище заповнене — новий блок відхилено, на полотні не лишається «привида», банер квоти
  await p.evaluate(() => { window.__mock.quota = window.__mock.total(); });
  await T(p, `fn.commit([{k:"n", id:"q1", data:{type:"process", text:"Понад квоту", who:"", x:0, y:200, w:200, h:80}}])`);
  await drained(p); const tq = Date.now(); await p.waitForFunction(() => !window.__studio.S.nodes.has("q1"), null, {timeout: 5000}).catch(() => {}); console.log("   (привид зник за", Date.now() - tq, "мс)");
  const q = await T(p, `return {ghost:S.nodes.has("q1"), werr:st.writeErrors.map(w => w.code), banner:!!document.querySelector(".banner, [data-banner=quota], #banner") && /місц|квот|5000|документ/i.test(document.body.innerText)}`);
  ok(!q.ghost, "квота: відхилений блок зник з полотна після перечитування " + JSON.stringify(q));
  ok(q.werr.includes("quota_exceeded"), "квота: відмову записано в writeErrors");
  ok(q.banner, "квота: користувач бачить пояснення");
  await p.evaluate(() => { window.__mock.quota = 5000; });
  // зміна наявного блока при заповненому сховищі дозволена (квота — лише на нові документи)
  await T(p, `fn.commit([{k:"n", id:"a", data:{...S.nodes.get("a"), text:"A змінено"}}])`); await drained(p);
  ok(await p.evaluate(pid => window.__mock.data[`projects/${pid}/nodes`].a.text === "A змінено", pid), "після квоти зміни наявних блоків зберігаються");

  // 2) update відсутнього документа: коментар видалив інший учасник, а тут його позначають вирішеним — коментар не воскресає
  await T(p, `fn.selectOnly(["b"])`); await p.keyboard.press("c"); await p.waitForSelector("#cIn"); await p.fill("#cIn", "Питання"); await p.click("#cSend"); await drained(p);
  const cid = await T(p, `return [...S.comments.keys()][0]`);
  ok(!!cid && await p.evaluate(([pid, cid]) => !!(window.__mock.data[`projects/${pid}/comments`] || {})[cid], [pid, cid]), "коментар збережено");
  // інший учасник видаляє коментар саме тоді, коли звідси надходить «вирішено» (update)
  await p.evaluate(([pid, cid]) => { window.__mock.hook = (op, c, id) => { if(op === "update" && c === `projects/${pid}/comments` && id === cid){ delete window.__mock.data[c][id]; window.__mock.save(); window.__mock.hook = null; } }; }, [pid, cid]);
  await p.click("#cList [data-cres]"); await drained(p);
  await p.waitForFunction(cid => !window.__studio.S.comments.has(cid), cid, {timeout: 3000}).catch(() => {});
  const u = await T(p, `return {has:S.comments.has(a[0]), werr:st.writeErrors.map(w => w.code), toast:document.querySelector("#toast").textContent}`, cid);
  ok(!u.has, "update відсутнього документа: зміну пропущено, «фантом» прибрано перечитуванням " + JSON.stringify(u));
  ok(!u.werr.includes("invalid_argument"), "update відсутнього документа — не помилка запису (документ видалив інший учасник)");
  ok(!(await p.evaluate(([pid, cid]) => !!(window.__mock.data[`projects/${pid}/comments`] || {})[cid], [pid, cid])), "update відсутнього документа: у сховищі його теж немає");

  // 3) офлайн-черга: без зв'язку зміни лишаються в localStorage, після перезавантаження доходять рівно раз
  await p.evaluate(() => { window.__mock.offline = true; });
  await T(p, `fn.commit([{k:"n", id:"o1", data:{type:"process", text:"Офлайн 1", who:"", x:0, y:400, w:200, h:80}}, {k:"n", id:"o2", data:{type:"process", text:"Офлайн 2", who:"", x:300, y:400, w:200, h:80}}])`);
  await T(p, `fn.commit([{k:"n", id:"a", data:{...S.nodes.get("a"), text:"A офлайн"}}])`);
  await p.waitForTimeout(1200);
  const out = await p.evaluate(() => { let n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("studio-outbox-v2:")) n += (JSON.parse(localStorage.getItem(k)).items || []).length; } return n; });
  ok(out >= 2, `офлайн: черга збережена в localStorage (${out} записів)`);
  ok(await T(p, `return S.nodes.has("o1") && S.nodes.get("a").text === "A офлайн"`), "офлайн: зміни видно на полотні");
  // перезавантаження вкладки: імітація сховища (init-скрипт) знову «онлайн» і читає базу з localStorage, студія відновлює свою чергу
  await p.reload(); await p.waitForSelector("#editor:not([hidden]), #home:not([hidden])");
  await p.waitForFunction(pid => !!((window.__mock.data[`projects/${pid}/nodes`] || {}).o2), pid, {timeout: 10000}).catch(() => {});
  await drained(p); await p.waitForTimeout(LAT * 6); await drained(p);
  const after = await p.evaluate(pid => { const d = window.__mock.data, n = d[`projects/${pid}/nodes`] || {}; let rest = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("studio-outbox-v2:")) rest += (JSON.parse(localStorage.getItem(k)).items || []).length; } return {o1:!!n.o1, o2:!!n.o2, a:n.a && n.a.text, rest, q1:!!n.q1}; }, pid);
  ok(after.o1 && after.o2 && after.a === "A офлайн", "офлайн: після перезавантаження черга дійшла до сховища " + JSON.stringify(after));
  ok(after.rest === 0, "офлайн: черга порожня після надсилання (без дублів)");
  ok(!after.q1, "блок, відхилений через квоту, не з'явився пізніше");
  ok((await p.evaluate(() => window.__studio.errors.length)) === 0, "без необроблених помилок");
  await br.close(); srv.close();
  console.log("помилки:", errs.length ? errs : "немає");
  process.exit(fail || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

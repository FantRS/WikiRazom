// e2e версії для claude.ai у локальному режимі (file://): node tests/e2e/claude-e2e.js
const path = require("path"), fs = require("fs"); const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({viewport: {width: 1360, height: 860}});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  const p = await ctx.newPage(); const errs = []; let fail = 0;
  p.on("pageerror", e => errs.push("PE " + e.message)); p.on("console", m => m.type() === "error" && !/ERR_FAILED|net::/.test(m.text()) && errs.push(m.text()));
  const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
  await p.goto("file://" + PATHS.artifact);
  await p.waitForSelector("#home:not([hidden])");
  await p.click("#hNew"); await p.fill("#npName", "Тест"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
  await p.evaluate(() => document.querySelectorAll(".tour").forEach(e => e.remove()));
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  await T(`fn.commit([
    {k:"n", id:"a", data:{type:"process", text:"**Жирний** _курсив_\\n- пункт один\\n- [Сайт](https://example.com)", who:"", x:80, y:80, w:240, h:120, fields:{system:"1С", sla:"4 год", cost:1200}}},
    {k:"n", id:"b", data:{type:"decision", text:"Умова?", who:"", x:80, y:320, w:200, h:120}},
    {k:"n", id:"c", data:{type:"process", text:"Кінець", who:"", x:480, y:320, w:200, h:80}},
    {k:"e", id:"e1", data:{from:"a", to:"b", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto", label:"так"}},
    {k:"e", id:"e2", data:{from:"b", to:"c", route:"elbow", style:"solid", arrow:"end", fromSide:"right", toSide:"left", fp:0.25, wp:[[360,340],[360,380]]}}])`);
  ok(await T(`return S.nodes.size === 3 && S.edges.size === 2`), "створено блоки й стрілки");
  const svg = await p.evaluate(() => { window.__studio.fn.renderNow(); return document.querySelector("#gN").innerHTML; });
  ok(svg.includes('font-weight="700"') && svg.includes("•"), "форматований текст: жирний і список у SVG");
  ok(svg.includes("1С") && svg.includes("4 год") && /1(?:&nbsp;|\s)200 ₴/.test(svg), "пігулки полів даних (система, SLA, вартість)");
  ok(await T(`const g = fn.edgeGeom(S.edges.get("e2")); return g.wps && g.wps.length === 2 && g.d.startsWith("M")`), "стрілка з вигинами будується");
  ok(await T(`const g = fn.edgeGeom(S.edges.get("e2")); const p = g.pts; for(let i=1;i<p.length;i++){ if(Math.abs(p[i][0]-p[i-1][0])>.6 && Math.abs(p[i][1]-p[i-1][1])>.6) return false; } return true`), "кутова стрілка з вигинами лишається ортогональною");
  ok(await T(`const n = S.nodes.get("c"); const b = fn.P("c"); const at = fn.nearestAttach(b, b.x - 2, b.y + b.h*0.25 + 1); return at && at.side === "left" && at.f === 0.25`), "точки підключення: знайдено лівий-верхній четвертинний");
  // групи
  await T(`fn.selectOnly(["a","b"]); fn.groupSel();`);
  ok(await T(`return S.nodes.get("a").group && S.nodes.get("a").group === S.nodes.get("b").group`), "групування");
  ok(await T(`return fn.expandGroup(["a"]).sort().join() === "a,b"`), "клік по блоку групи виділяє всю групу");
  await T(`fn.ungroupSel()`); ok(await T(`return !S.nodes.get("a").group`), "розгрупування");
  // блокування
  await T(`fn.selectOnly(["c"]); fn.toggleLockSel();`);
  await T(`fn.commit([{k:"n", id:"c", data:{...S.nodes.get("c"), x:999}}])`);
  ok(await T(`return S.nodes.get("c").x === 480 && S.nodes.get("c").locked === true`), "заблокований блок не рухається");
  await T(`fn.selectOnly(["c"]); fn.deleteSel();`);
  ok(await T(`return S.nodes.has("c")`), "заблокований блок не видаляється");
  await T(`fn.toggleLockSel()`); ok(await T(`return !S.nodes.get("c").locked`), "розблокування");
  // аркуші
  await p.click("#shAdd"); await p.click("text=Порожній аркуш"); await p.waitForSelector("#modal input"); await p.fill("#modal input", "Як буде"); await p.click("#modal .btn.primary");
  await p.waitForFunction(() => window.__studio.S.sheet !== ""); ok(await T(`return S.nodes.size === 0 && S.allNodes.size === 3`), "новий аркуш порожній, дані основного збережені");
  await T(`fn.commit([{k:"n", id:"z", data:{type:"process", text:"На аркуші 2", who:"", x:0, y:0, w:200, h:80}}])`);
  ok(await T(`return S.allNodes.get("z").sheet === S.sheet && S.nodes.size === 1`), "новий блок отримує аркуш");
  await T(`fn.switchSheet("")`); ok(await T(`return S.nodes.size === 3 && !S.nodes.has("z") && S.edges.size === 2`), "перемикання на основний аркуш");
  ok(await p.evaluate(() => document.querySelectorAll("#sheets [role=tab]").length === 2 && !!document.querySelector("#sheets #shAdd") && !!document.querySelector("#sheets #shMore")), "смужка аркушів: основний, Як буде, ⋯, +");
  // вкладення
  await T(`fn.selectOnly(["a"])`);
  await p.evaluate(async () => { const c = document.createElement("canvas"); c.width = 300; c.height = 200; const x = c.getContext("2d"); x.fillStyle = "#39c"; x.fillRect(0, 0, 300, 200); const b = await new Promise(r => c.toBlob(r, "image/png")); await window.__studio.fn.attachFiles("a", [new File([b], "скрін 1С.png", {type: "image/png"})]); });
  ok(await T(`return fn.filesOf("a").length === 1 && fn.filesOf("a")[0].type === "image/jpeg"`), "вкладення: зображення стиснуто до JPEG і збережено");
  await p.waitForTimeout(300); ok((await p.evaluate(() => document.querySelector("#gN").innerHTML)).includes('data-part="fbadge"'), "бейдж скріпки на блоці");
  ok(await p.evaluate(() => document.querySelectorAll("#fList .fitem").length) === 1, "вкладення видно в панелі");
  // таблиця процесу
  await T(`fn.openProcessTable()`); ok(await p.evaluate(() => document.querySelectorAll("#modal tbody tr").length) === 3, "таблиця процесу: 3 рядки");
  await p.keyboard.press("Escape");
  // скасування
  await T(`fn.commit([{k:"n", id:"a", data:{...S.nodes.get("a"), text:"Змінено"}}]); fn.undo();`);
  ok(await T(`return S.nodes.get("a").text.startsWith("**Жирний**")`), "скасування працює");
  // --- безпека виводу й регресії після рев'ю ---
  await p.evaluate(async () => { const {S, DB} = window.__studio; const pid = S.pid; await DB.collection(`projects/${pid}/nodes`).doc("evil").set({type: "process", text: "x", x: 700, y: 40, w: 200, h: 80, color: 'x)"/><image href="x" onerror="window.__pwn1=1"/><rect fill="'}); });
  await p.waitForTimeout(500);
  ok(await p.evaluate(() => !window.__pwn1 && !document.querySelector("#gN image, #gZ image") && window.__studio.S.nodes.get("evil").color === undefined), "XSS через color блока в базі нейтралізовано");
  await p.evaluate(async () => { const {S, DB} = window.__studio; await DB.collection("projects").doc(S.pid).update({thumb: [[0, 0, 100, 50, "process", '"/><image href="x" onerror="window.__pwn4=1"/><rect fill="'], ["a", 0, 1, 1, "process", ""]]}); });
  await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.waitForTimeout(400);
  ok(await p.evaluate(() => !window.__pwn4 && !document.querySelector("#hGrid image")), "XSS через thumb проєкту нейтралізовано");
  await p.evaluate(() => document.querySelector("[data-open]").click()); await p.waitForSelector("#editor:not([hidden])");
  await T(`fn.commit([{k:"n", id:"a", data:{...S.nodes.get("a"), text:"Нова версія"}}])`);
  await p.evaluate(async () => { const {S, DB} = window.__studio; await DB.collection(`projects/${S.pid}/nodes`).doc("a").update({color: "green"}); });
  await p.waitForTimeout(300); await T(`fn.undo()`);
  ok(await T(`const n = S.nodes.get("a"); return n.color === "green" && n.text.startsWith("**Жирний**")`), "Ctrl+Z повертає лише свої поля і не затирає чужий колір");
  await T(`fn.selectOnly(["a","b"]); fn.groupSel(); fn.copySel(); fn.paste([900, 900]);`);
  ok(await T(`const gs = new Set([...S.nodes.values()].map(n => n.group).filter(Boolean)); return gs.size === 2`), "вставлена копія групи отримує нову групу");
  await T(`fn.commit([{k:"n", id:"csv1", data:{type:"process", text:'=HYPERLINK("http://x")', x:0, y:600, w:200, h:80}}])`);
  ok(await T(`return fn.tableCSV(fn.processRows()).includes("'=HYPERLINK")`), "CSV: формули нейтралізуються");
  await T(`fn.commit([{k:"n", id:"ctl", data:{type:"process", text:"a\u0001b\u000cc", x:0, y:700, w:200, h:80}}])`);
  const docxOk = await p.evaluate(async () => { const f = window.__studio.fn; const b = await f.protocolDOCX(f.buildProtocol({title: "t\u0001", table: 1}), false); const files = await f.unzip(await b.arrayBuffer()); const xml = new TextDecoder().decode(await files.get("word/document.xml")()); return xml.includes("<w:t") && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml); });
  ok(docxOk, "DOCX не містить недопустимих керуючих символів");
  // --- великий файл нарізається на шматки ---
  await T(`fn.selectOnly(["a"])`);
  const chunkRes = await p.evaluate(async () => { const f = window.__studio.fn, S = window.__studio.S; const txt = "рядок тексту для перевірки нарізання на шматки\n".repeat(16000); await f.attachFiles("a", [new File([txt], "великий.txt", {type: "text/plain"})]); await new Promise(r => setTimeout(r, 800)); const fl = f.filesOf("a").find(x => x.name === "великий.txt"); const back = await f.loadFileData(S.pid, fl); const orig = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(new File([txt], "x.txt", {type: "text/plain"})); }); return {chunks: fl.chunks, size: fl.size, same: back.length > 0 && back.replace(/^data:[^,]*,/, "") === orig.replace(/^data:[^,]*,/, "")}; });
  ok(chunkRes.chunks >= 4 && chunkRes.same, "файл ~1 МБ у claude.ai нарізано на " + chunkRes.chunks + " шматків і зібрано назад без втрат");
  ok(await p.evaluate(() => { const {fn} = window.__studio; const r = fn.mergePatch({a: {x: 1, y: 2}, b: 1}, {a: {y: {__delete__: true}, z: 3}, b: {__delete__: true}}); return JSON.stringify(r) === '{"a":{"x":1,"z":3}}'; }), "mergePatch: вкладене злиття й видалення");
  // --- велика схема: малюється лише видима частина, дрібний масштаб — спрощено, перетягування коректне ---
  {
    await T(`const ops = []; for(let i = 0; i < 600; i++) ops.push({k:"n", id:"big" + i, data:{type:"process", text:"Великий " + i, x:(i % 30) * 300, y:5000 + Math.floor(i / 30) * 200, w:220, h:84}}); for(let i = 1; i < 600; i++) if(i % 30) ops.push({k:"e", id:"bge" + i, data:{from:"big" + (i - 1), to:"big" + i, route:"elbow"}}); fn.commit(ops);`);
    await p.waitForTimeout(300);
    await T(`S.view = {x:100, y:100 - 5000, k:1}; fn.renderNow();`);
    const dom1 = await T(`return {near:!!document.querySelector('#gN [data-part=node][data-id="big0"]'), far:!!document.querySelector('#gN [data-part=node][data-id="big599"]'), total:document.querySelectorAll("#gN [data-part=node]").length, nodes:S.nodes.size}`);
    ok(dom1.near && !dom1.far && dom1.total < dom1.nodes / 3, `на великій схемі в DOM лише видимі блоки (${dom1.total} з ${dom1.nodes})`);
    await T(`S.view = {x:100 - 29*300 + 600, y:100 - 5000 - 19*200 + 300, k:1}; fn.renderNow();`);
    ok(await T(`return !!document.querySelector('#gN [data-part=node][data-id="big599"]') && !document.querySelector('#gN [data-part=node][data-id="big0"]')`), "після зсуву камери з'являються блоки, що стали видимими");
    await T(`S.view = {x:200, y:100 - 5000*0.15, k:0.15}; fn.renderNow();`);
    ok(await T(`const g = document.querySelector('#gN [data-part=node][data-id="big10"]'); return !!g && !g.querySelector("text")`), "дрібний масштаб: блоки спрощені (без тексту)");
    await T(`S.view = {x:100, y:100 - 5000, k:1}; fn.renderNow();`);
    ok(await T(`return !!document.querySelector('#gN [data-part=node][data-id="big0"] text')`), "повернення масштабу: текст знову є");
    const bx = await T(`const r = document.querySelector('#gN [data-part=node][data-id="big1"]').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]`);
    const d0 = await T(`const g = document.querySelector('#gE [data-part=edge][data-id="bge1"] path:nth-of-type(2)'); return g && g.getAttribute("d")`);
    await p.mouse.move(bx[0], bx[1]); await p.mouse.down(); for(let i = 1; i <= 10; i++) await p.mouse.move(bx[0] + i * 8, bx[1] + i * 12); await p.mouse.up();
    await p.waitForTimeout(200);
    const moved = await T(`const n = S.nodes.get("big1"); const g = document.querySelector('#gE [data-part=edge][data-id="bge1"] path:nth-of-type(2)'); return {x:n.x, y:n.y, d:g && g.getAttribute("d")}`);
    ok(moved.x !== 300 && moved.y !== 5000, "перетягування на великій схемі змінює позицію");
    ok(!!d0 && !!moved.d && moved.d !== d0, "стрілка до перетягнутого блока перемальована");
    // стрілка з проміжними точками далеко від своїх блоків видима, коли її шлях на екрані
    await T(`fn.commit([{k:"n", id:"W1", data:{type:"process", text:"W1", x:9000, y:5000, w:220, h:84}}, {k:"n", id:"W2", data:{type:"process", text:"W2", x:9000, y:5400, w:220, h:84}}, {k:"e", id:"eW", data:{from:"W1", to:"W2", route:"elbow", wp:[[600, 5040], [600, 5440]]}}]); S.view = {x:100, y:100 - 5000, k:1}; fn.renderNow();`);
    ok(await T(`return !!document.querySelector('#gE [data-part=edge][data-id="eW"]')`), "стрілка з проміжними точками не ховається, коли її шлях на екрані");
    await T(`fn.commit([{k:"e", id:"eW", data:null}, {k:"n", id:"W1", data:null}, {k:"n", id:"W2", data:null}]);`);
    await T(`fn.commit([...S.nodes.keys()].filter(id => id.startsWith("big")).map(id => ({k:"n", id, data:null})).concat([...S.edges.keys()].filter(id => id.startsWith("bge")).map(id => ({k:"e", id, data:null}))));`);
  }
  // --- обмеження сховища claude.ai ---
  {
    // велика версія (>200 КБ) зберігається частинами й відновлюється
    await T(`const ops = []; for(let i = 0; i < 700; i++) ops.push({k:"n", id:"vv" + i, data:{type:"process", text:"Довгий текст блока для перевірки великої версії номер " + i + " ".repeat(5) + "ґєїі".repeat(40), x:(i % 25) * 260, y:9000 + Math.floor(i / 25) * 150, w:220, h:84}}); fn.commit(ops);`);
    await p.waitForTimeout(400);
    const big = await T(`return fn.docBytes(JSON.stringify({nodes:Object.fromEntries(S.allNodes), edges:Object.fromEntries(S.allEdges)}))`);
    await T(`fn.saveVersion("Велика")`);
    await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000});
    const vr = await p.evaluate(async () => { const {S, fn} = window.__studio; const v = S.versions.find(x => x.name === "Велика"); const fresh = {...v}; delete fresh._data; const d = await fn.versionData(fresh); return {chunks: v.chunks, nodes: Object.keys(d.nodes).length, all: S.allNodes.size}; });
    ok(big > 256 * 1024 && vr.chunks > 1 && vr.nodes === vr.all, `версія ${Math.round(big / 1024)} КБ збережена частинами (${vr.chunks}) і читається повністю`);
    await T(`fn.deleteVersion(S.versions.find(x => x.name === "Велика"))`);
    await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000});
    ok(await T(`return !Object.keys(JSON.parse(localStorage.getItem("studio-schem-local-v2"))).some(c => c.endsWith("/verdata") && Object.keys(JSON.parse(localStorage.getItem("studio-schem-local-v2"))[c]).length)`), "видалення версії прибирає її частини");
    await T(`fn.commit([...S.nodes.keys()].filter(id => id.startsWith("vv")).map(id => ({k:"n", id, data:null})))`);
    // зміна блока, який інша вкладка вже видалила: не воскрешає його і не ламає редагування
    await T(`fn.commit([{k:"n", id:"gone1", data:{type:"process", text:"Буде видалено", x:0, y:-400, w:220, h:84}}])`);
    await p.waitForFunction(() => window.__studio.pending === 0);
    await p.evaluate(() => { const k = "studio-schem-local-v2", d = JSON.parse(localStorage.getItem(k)); const c = Object.keys(d).find(c => c.endsWith("/nodes") && d[c].gone1); delete d[c].gone1; d["#del"] = {...(d["#del"] || {}), [c + "/gone1"]: Date.now()}; localStorage.setItem(k, JSON.stringify(d)); dispatchEvent(new StorageEvent("storage", {key:k})); }); // так видаляє інша вкладка (з позначкою видалення; браузер повідомляє про це подією storage)
    await T(`fn.commit([{k:"n", id:"gone1", data:{...S.allNodes.get("gone1"), text:"Змінено після видалення"}}])`);
    await p.waitForFunction(() => window.__studio.pending === 0); await p.waitForTimeout(200);
    ok(await p.evaluate(() => { const d = JSON.parse(localStorage.getItem("studio-schem-local-v2")); return !Object.keys(d).some(c => c.endsWith("/nodes") && d[c].gone1); }), "зміна вже видаленого блока не воскрешає його");
    // журнал змін не росте безмежно
    await p.evaluate(() => { const {S, fn} = window.__studio; for(let i = 0; i < 160; i++){ fn.logChange([{k:"n", before:null, after:{}}]); fn.flushLog(); } });
    await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000});
    const logN = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem("studio-schem-local-v2")); const c = Object.keys(d).find(c => c.endsWith("/log")); return c ? Object.keys(d[c]).length : 0; });
    const ring = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem("studio-schem-local-v2")); const c = Object.keys(d).find(c => c.endsWith("/logring")); const r = c && d[c].ring; return r ? Object.keys(r.e || {}).length : null; });
    ok(logN === 0 && ring >= 30 && ring <= 200, "журнал змін — один документ logring/ring (" + logN + " окремих, " + ring + " записів у ring)");
    ok(await T(`return S.log.length >= 30 && S.log.every(l => typeof l.at === "number")`), "журнал з ring читається як окремі записи");
  }
  // гарячі клавіші працюють після клацання по галочці в панелі властивостей
  await T(`fn.selectOnly([])`); await p.waitForTimeout(100);
  const cb = await p.$("#insp input[type=checkbox]");
  if(cb){
    await cb.click(); await cb.click();
    const ids0 = await T(`return [...S.nodes.keys()]`);
    await p.keyboard.press("1"); await p.waitForTimeout(300);
    const added = await T(`return [...S.nodes.keys()].filter(id => !a[0].includes(id))`, ids0);
    await p.keyboard.press("Escape");
    ok(added.length === 1, "після клацання по галочці клавіша 1 додає блок");
    await T(`fn.undo()`);
  } else ok(false, "у панелі проєкту немає галочки для перевірки");
  // --- B1: редагування й скасування без втрат даних (окремий проєкт на реалістичній схемі) ---
  {
    const seed = require(path.join(PATHS.fixtures, "seed-process.js"));
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    await p.click("#hNew"); await p.fill("#npName", "Редагування"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(300);
    await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
    await T(`fn.commit(a[0]); S.view = {x:40, y:40, k:0.5}; fn.renderNow(); S.undo = []; S.redo = [];`, seed());
    const blur = () => p.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    const key = async k => { await blur(); await p.keyboard.press(k); await p.waitForTimeout(120); };
    const ec = () => T(`fn.renderNow(); return {all:S.allEdges.size, dom:document.querySelectorAll("#gE [data-part=edge]").length}`);
    const snap = () => T(`const st = o => { const r = {}; for(const k of Object.keys(o).sort()) r[k] = o[k]; return r; }; return JSON.stringify({n:[...S.allNodes.entries()].sort().map(([k,v]) => [k, st(v)]), e:[...S.allEdges.entries()].sort().map(([k,v]) => [k, st(v)])})`);
    const E0 = await ec(), S0 = await snap();
    // 1. скасування видалення / вирізання / відновлення версії повертає стрілки
    await T(`fn.selectOnly(["s1"])`); await key("Delete");
    ok(await T(`return !S.allNodes.has("s1") && !["e0","e1","e3"].some(id => S.allEdges.has(id))`), "Delete прибирає блок s1 з його стрілками");
    await key("Control+z"); let E = await ec();
    ok(await T(`return ["e0","e1","e3"].every(id => S.allEdges.has(id))`) && E.all === E0.all && E.dom === E0.dom, `Delete → Ctrl+Z повертає всі стрілки (${E.all}/${E0.all}, у DOM ${E.dom}/${E0.dom})`);
    await T(`fn.selectOnly(["s1"])`); await key("Control+x");
    ok(await T(`return !S.allNodes.has("s1")`), "Ctrl+X вирізає блок");
    await key("Control+z"); E = await ec();
    ok(E.all === E0.all && E.dom === E0.dom && (await snap()) === S0, "Ctrl+X → Ctrl+Z повертає схему повністю");
    await T(`fn.selectOnly(["s9","s10","s11"])`); await key("Delete"); await key("Control+z");
    ok((await snap()) === S0, "видалення кількох блоків (s9–s11) → Ctrl+Z повертає всі стрілки");
    await T(`fn.selectOnly(["s9","s10","s11"])`); await key("Delete"); await key("Control+z"); await key("Control+Shift+z");
    ok(await T(`return !S.allNodes.has("s10") && !S.allEdges.has("e11")`), "повтор видалення знову прибирає блоки");
    await key("Control+z"); ok((await snap()) === S0, "повтор → скасування повертає стрілки");
    await T(`fn.saveVersion("До видалення")`);
    await T(`fn.selectOnly(["s5","s6"])`); await key("Delete");
    await T(`fn.commit([{k:"n", id:"X1", data:{type:"process", text:"X1", x:0, y:900, w:200, h:80}}, {k:"n", id:"X2", data:{type:"process", text:"X2", x:300, y:900, w:200, h:80}}, {k:"e", id:"eX", data:{from:"X1", to:"X2"}}])`);
    const preRestore = await snap();
    await T(`return fn.versionData(S.versions.find(v => v.name === "До видалення")).then(d => fn.replaceAll(JSON.parse(JSON.stringify(d))))`);
    ok((await ec()).all === E0.all && !(await T(`return S.allEdges.has("eX")`)), "відновлення версії повертає стрілки до збереженого стану");
    await key("Control+z");
    ok((await snap()) === preRestore, "Ctrl+Z після відновлення версії повертає попередній стан разом зі стрілками");
    await key("Control+z"); await key("Control+z");
    E = await ec(); ok(E.all === E0.all && (await snap()) === S0, "ще два Ctrl+Z — кількість стрілок знову початкова (" + E.all + ")");
    // 2. вигини стрілок їдуть разом із блоками
    await T(`fn.commit([{k:"n", id:"A", data:{type:"process", text:"A", x:100, y:1100, w:220, h:84}}, {k:"n", id:"B", data:{type:"process", text:"B", x:500, y:1300, w:220, h:84}}, {k:"e", id:"AB", data:{from:"A", to:"B", route:"elbow", wp:[[184,1392]], mx:400}}]); S.view = {x:0, y:-1000, k:1}; fn.renderNow(); fn.selectOnly(["A","B"]);`);
    const ca = await T(`const r = document.querySelector('#gN [data-part=node][data-id="A"]').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]`);
    await p.mouse.move(ca[0], ca[1]); await p.mouse.down(); for(let i = 1; i <= 10; i++) await p.mouse.move(ca[0] + i * 20.4, ca[1] + i * 10);
    const live = await T(`const g = fn.edgeGeom(S.edges.get("AB")); return g.wps[0]`);
    await p.mouse.up(); await p.waitForTimeout(150);
    const mv = await T(`const na = S.nodes.get("A"), nb = S.nodes.get("B"), e = S.edges.get("AB"); return {dx:na.x - 100, dy:na.y - 1100, bdx:nb.x - 500, bdy:nb.y - 1300, wp:e.wp, mx:e.mx}`);
    ok((mv.dx || mv.dy) && mv.dx === mv.bdx && mv.dy === mv.bdy && mv.wp[0][0] === 184 + mv.dx && mv.wp[0][1] === 1392 + mv.dy && mv.mx === 400 + mv.dx, `перетягування двох блоків зсуває точку вигину на (${mv.dx},${mv.dy}): ${JSON.stringify(mv.wp)}`);
    ok(live[0] === mv.wp[0][0] && live[1] === mv.wp[0][1], "під час перетягування вигин уже малюється на новому місці");
    await key("Control+z");
    ok(await T(`const e = S.edges.get("AB"); return S.nodes.get("A").x === 100 && S.nodes.get("B").y === 1300 && e.wp[0][0] === 184 && e.wp[0][1] === 1392 && e.mx === 400`), "один Ctrl+Z повертає і блоки, і вигин");
    await T(`fn.selectOnly(["A","B"])`); await key("ArrowRight");
    ok(await T(`const e = S.edges.get("AB"); return S.nodes.get("A").x === 108 && e.wp[0][0] === 192 && e.mx === 408`), "стрілка клавіатурою зсуває вигини разом із блоками");
    await key("Control+z");
    await T(`fn.selectOnly(["A","B"])`); await key("Control+c"); await key("Control+v");
    const pe = await T(`const ids = [...S.sel]; const e = [...S.edges.values()].find(e => ids.includes(e.from) && ids.includes(e.to)); return e && {wp:e.wp, mx:e.mx}`);
    ok(pe && pe.wp[0][0] === 184 + 32 && pe.wp[0][1] === 1392 + 32 && pe.mx === 432, "вставлена копія має вигини, зсунуті разом із блоками: " + JSON.stringify(pe));
    await key("Control+z");
    // 4. Ctrl+C не кладе службовий маркер у текст
    await T(`S.view = {x:40, y:40, k:0.5}; fn.renderNow(); fn.selectOnly(["s1"])`); await key("Control+c");
    await T(`fn.selectOnly(["s3"])`); await key("Enter"); await p.waitForSelector(".editor-inp"); await p.keyboard.press("Control+v"); await p.keyboard.press("Escape"); await p.waitForTimeout(100);
    const s3 = await T(`return S.allNodes.get("s3").text`);
    ok(s3 === "Перевірити заявку" && !s3.includes("studio-blocks:"), "Ctrl+V у полі редагування вставляє текст блока, а не маркер: " + s3);
    await key("Control+z");
    const n1 = await T(`return S.allNodes.size`); await T(`fn.selectOnly(["s1"])`); await key("Control+c"); await key("Control+v");
    ok(await T(`return S.allNodes.size === a[0] + 1 && S.nodes.get([...S.sel][0]).text === "Перевірити заявку"`, n1), "Ctrl+V на полотні створює копію блока");
    await key("Control+z");
    const n2 = await T(`return S.allNodes.size`);
    await p.evaluate(() => { const S = window.__studio.S; S.clip = null; const dt = new DataTransfer(); dt.setData("text/plain", "Чужий"); dt.setData("application/x-studio-blocks", JSON.stringify({mark:"studio-blocks:other", nodes:{q1:{type:"process", text:"Чужий 1", x:0, y:0, w:200, h:80, color:'x"/><image onerror=1>'}, q2:{type:"bogus", text:"Чужий 2", x:300, y:0}}, edges:{k1:{from:"q1", to:"q2"}, k2:{from:"q1", to:"nope"}}})); document.dispatchEvent(new ClipboardEvent("paste", {clipboardData:dt, bubbles:true, cancelable:true})); });
    await p.waitForTimeout(100);
    ok(await T(`const ids = [...S.sel]; const ns = ids.map(id => S.allNodes.get(id)); return S.allNodes.size === a[0] + 2 && ns.every(n => /^Чужий \\d$/.test(n.text) && n.color === undefined && n.type === "process") && [...S.allEdges.values()].filter(e => ids.includes(e.from)).length === 1 && ![...S.allNodes.values()].some(n => /studio-blocks/.test(n.text))`, n2), "блоки з буфера іншої вкладки вставляються очищеними, без маркера й без «висячих» стрілок");
    await key("Control+z");
    { // буфер зі службовою позначкою старої версії (вкладка, відкрита до оновлення) не створює блок «studio-blocks:…»
      const n3 = await T(`return S.allNodes.size`);
      await p.evaluate(() => { const dt = new DataTransfer(); dt.setData("text/plain", "studio-blocks:c1k2j3h4lmnop"); document.dispatchEvent(new ClipboardEvent("paste", {clipboardData:dt, bubbles:true, cancelable:true})); });
      await p.waitForTimeout(100);
      ok(await T(`return S.allNodes.size === a[0] && ![...S.allNodes.values()].some(n => /studio-blocks:/.test(n.text))`, n3), "позначка буфера від старої версії не стає текстовим блоком");
      // блоки з чужого буфера — недовірені: кількість стрілок обмежено, як і кількість блоків
      const e3 = await T(`return S.allEdges.size`);
      await p.evaluate(() => { const edges = {}; for(let i = 0; i < 6000; i++) edges["x" + i] = {from:"q1", to:"q2"}; const dt = new DataTransfer(); dt.setData("text/plain", "Q"); dt.setData("application/x-studio-blocks", JSON.stringify({mark:"studio-blocks:flood", nodes:{q1:{type:"process", text:"Q1", x:0, y:0, w:200, h:80}, q2:{type:"process", text:"Q2", x:0, y:200, w:200, h:80}}, edges})); document.dispatchEvent(new ClipboardEvent("paste", {clipboardData:dt, bubbles:true, cancelable:true})); });
      await p.waitForTimeout(300);
      ok(await T(`return S.allNodes.size === a[0] + 2 && S.allEdges.size - a[1] <= 4000`, n3, e3), "вставка з чужого буфера обмежує кількість стрілок");
      await key("Control+z");
    }
    // 7. поле процесу не стирає чужі поля
    await T(`fn.commit([{k:"n", id:"s7", data:{...S.nodes.get("s7"), fields:{system:"WMS", sla:"2 год", volume:"200 палет/день", kpi:"99.5%"}}}]); S.itab = "details"; S.inspOpen = true; fn.selectOnly(["s7"]);`);
    await p.waitForSelector("#iFsla"); await p.fill("#iFsla", "3 год"); await p.$eval("#iFsla", el => el.dispatchEvent(new Event("change")));
    ok(await T(`return JSON.stringify(S.allNodes.get("s7").fields) === JSON.stringify({system:"WMS", sla:"3 год", volume:"200 палет/день", kpi:"99.5%"})`), "зміна SLA в панелі не стирає поля volume/kpi");
    await p.fill("#iFsla", ""); await p.$eval("#iFsla", el => el.dispatchEvent(new Event("change")));
    ok(await T(`const f = S.allNodes.get("s7").fields; return !("sla" in f) && f.kpi === "99.5%"`), "очищене поле прибирається, решта лишається");
    // 10. різні статуси у виділенні
    await T(`fn.commit(["s12","s13","s14"].map((id, i) => ({k:"n", id, data:{...S.nodes.get(id), status:["agreed", "discuss", "done"][i]}}))); fn.selectOnly(["s12","s13","s14","s15"]);`);
    await p.waitForSelector("#iStatus");
    ok(await p.$eval("#iStatus", el => el.value === "__mixed" && el.selectedOptions[0].textContent === "Різні"), "різні статуси у виділенні показуються як «Різні»");
    // 8. Ctrl+Z на іншому аркуші показує, що змінилося
    await T(`fn.saveSheets([...fn.sheetsOf(S.projects.get(S.pid)), {id:"shB", name:"Як буде"}]); fn.selectOnly(["s25","s26","s27"]); fn.copySel(); fn.switchSheet("shB"); fn.paste();`);
    ok(await T(`return S.sheet === "shB" && S.nodes.size === 3`), "3 блоки вставлено на аркуш «Як буде»");
    await T(`fn.switchSheet("")`); const nMain = await T(`return S.allNodes.size`);
    await key("Control+z");
    const xs = await T(`return {sheet:S.sheet, all:S.allNodes.size, vis:S.nodes.size, toast:document.querySelector("#toast").textContent}`);
    ok(xs.sheet === "shB" && xs.all === nMain - 3 && xs.vis === 0 && xs.toast === "Скасовано на аркуші «Як буде»", "Ctrl+Z змін іншого аркуша перемикає на нього й повідомляє: " + JSON.stringify(xs));
    await key("Control+Shift+z");
    ok(await T(`return S.sheet === "shB" && S.nodes.size === 3`), "повтор на тому ж аркуші — без перемикання");
    await T(`fn.switchSheet("")`); await T(`fn.commit([{k:"n", id:"s0", data:{...S.nodes.get("s0"), text:"Старт!"}}])`); await key("Control+z");
    ok(await T(`return S.sheet === "" && S.nodes.get("s0").text === "Старт: заявка магазину"`), "Ctrl+Z на тому ж аркуші працює як раніше");
    // 5. набраний текст не губиться: «Назад» у браузері та перезавантаження
    await T(`S.itab = "text"; S.inspOpen = true; fn.selectOnly(["s4"]); fn.renderNow();`); await p.waitForSelector("#iText");
    await p.click("#iText"); await p.keyboard.press("End"); await p.keyboard.type(" перевірити залишки у WMS");
    const pidE = await T(`return S.pid`);
    await p.evaluate(() => history.back()); await p.waitForSelector("#home:not([hidden])");
    await p.evaluate(pid => { location.hash = "#p-" + pid; }, pidE); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(300);
    ok(await T(`return S.allNodes.get("s4").text.endsWith("у WMS")`), "текст із панелі зберігся після «Назад» у браузері");
    await T(`S.view = {x:40, y:40, k:1}; fn.renderNow();`);
    const c8 = await T(`const r = document.querySelector('#gN [data-part=node][data-id="s0"]').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]`);
    await p.mouse.dblclick(c8[0], c8[1]); await p.waitForSelector(".editor-inp"); await p.keyboard.press("End"); await p.keyboard.type(" (до 10:00)");
    await p.reload(); await p.waitForSelector("#editor:not([hidden])"); await p.waitForFunction(() => window.__studio.S.allNodes.size > 10); await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 10000});
    ok(await T(`return S.allNodes.get("s0").text.endsWith("(до 10:00)")`), "текст, набраний на полотні, зберігся після перезавантаження сторінки");
  }
  // ---------- B6: геометрія стрілок, підписи над блоками, PDF сторінками, шаблон з аркушами й ролями ----------
  {
    const newProj = async name => { await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.click("#hNew"); await p.fill("#npName", name); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove())); };
    await newProj("B6 стрілки");
    // стрілка з закріпленими сторонами (правий → лівий) після перестановки блока ліворуч униз: не йде крізь блоки, наконечник видно
    await T(`fn.commit([{k:"n", id:"A", data:{type:"process", text:"A", who:"", x:400, y:150, w:220, h:84}}, {k:"n", id:"B", data:{type:"process", text:"B", who:"", x:160, y:416, w:220, h:84}},
      {k:"n", id:"C", data:{type:"process", text:"C", who:"", x:-400, y:150, w:220, h:84}},
      {k:"e", id:"fx", data:{from:"A", to:"B", route:"elbow", style:"solid", arrow:"end", fromSide:"right", toSide:"left"}},
      {k:"e", id:"rr", data:{from:"A", to:"C", route:"elbow", style:"solid", arrow:"end", fromSide:"right", toSide:"right"}},
      {k:"e", id:"cv", data:{from:"A", to:"B", route:"curve", style:"solid", arrow:"end", fromSide:"right", toSide:"left"}}]); S.view = {x:500, y:0, k:1}; fn.renderNow();`);
    const geo = await T(`const hit = (p, q, r) => Math.max(p[0], q[0]) > r.x + 3 && Math.min(p[0], q[0]) < r.x + r.w - 3 && Math.max(p[1], q[1]) > r.y + 3 && Math.min(p[1], q[1]) < r.y + r.h - 3;
      const res = {}; for(const id of ["fx", "rr"]){ const e = S.edges.get(id), g = fn.edgeGeom(e), A = S.nodes.get(e.from), B = S.nodes.get(e.to); let cross = false; for(let i = 1; i < g.pts.length; i++) if(hit(g.pts[i-1], g.pts[i], A) || hit(g.pts[i-1], g.pts[i], B)) cross = true;
        const base = [g.t[0] - g.td[0]*10, g.t[1] - g.td[1]*10], inB = base[0] > B.x + 1 && base[0] < B.x + B.w - 1 && base[1] > B.y + 1 && base[1] < B.y + B.h - 1; res[id] = {cross, inB, td:g.td}; }
      const c = fn.edgeGeom(S.edges.get("cv")); res.cv = c.sd; return res;`);
    ok(!geo.fx.cross && !geo.fx.inB, "закріплені сторони після перестановки: стрілка не йде крізь блоки, наконечник поза блоком " + JSON.stringify(geo.fx));
    ok(!geo.rr.cross && !geo.rr.inB && geo.rr.td[0] < 0, "стрілка «праворуч → праворуч» до блока ліворуч: напрямок наконечника не губиться " + JSON.stringify(geo.rr));
    ok(geo.cv[1] < 0 || geo.cv[0] < 0, "крива із закріпленою стороною, що дивиться від іншого блока: сторони вибираються автоматично");
    // «+» біля блока і з'єднання без точки кріплення зберігають сторони як «auto»
    await T(`fn.quickAdd("A", "right"); fn.connect("B", "C");`); await p.waitForTimeout(80); await p.keyboard.press("Escape");
    ok(await T(`const e = [...S.edges.values()].find(e => e.from === "A" && !["B", "C"].includes(e.to)), c = [...S.edges.values()].find(e => e.from === "B" && e.to === "C"); return !!e && !!c && [e.fromSide, e.toSide, c.fromSide, c.toSide].every(s => s === "auto")`), "«+» і з'єднання без точки кріплення: сторони стрілки автоматичні");
    // довгий підпис: в окремому шарі над блоками, не накриває наконечник
    await T(`fn.commit([{k:"n", id:"D", data:{type:"decision", text:"Є товар?", who:"", x:200, y:700, w:200, h:120}}, {k:"n", id:"E", data:{type:"process", text:"E", who:"", x:560, y:720, w:220, h:84}},
      {k:"e", id:"lab", data:{from:"D", to:"E", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto", label:"так, але лише якщо є підтвердження від логіста"}}]); S.view = {x:0, y:-500, k:1}; fn.renderNow();`);
    const lb = await T(`const el = document.querySelector('#gL [data-part=edge][data-id="lab"] rect'); if(!el) return null; const r = {x:+el.getAttribute("x"), y:+el.getAttribute("y"), w:+el.getAttribute("width"), h:+el.getAttribute("height")};
      const g = fn.edgeGeom(S.edges.get("lab")), E = S.nodes.get("E"), tip = [g.t[0] - g.td[0]*16, g.t[1] - g.td[1]*16], inR = q => q[0] >= r.x && q[0] <= r.x + r.w && q[1] >= r.y && q[1] <= r.y + r.h;
      const order = [...document.querySelector("#vp").children].map(c => c.id); return {after:order.indexOf("gL") > order.indexOf("gN"), tip:inR(tip) || inR(g.t), overE:r.x + r.w > E.x && r.y + r.h > E.y && r.y < E.y + E.h && r.x < E.x + E.w}`);
    ok(lb && lb.after && !lb.tip && !lb.overE, "довгий підпис стрілки — над блоками (#gL), не накриває наконечник і не залазить на блок " + JSON.stringify(lb));
    // схема на 150 блоків → PDF на кількох сторінках A4, текст блоків ≥ 8 pt
    await newProj("B6 PDF");
    await T(`const ops = []; for(let i = 0; i < 150; i++) ops.push({k:"n", id:"p" + i, data:{type:"process", text:"Крок " + i, who:"", x:(i % 15) * 300, y:Math.floor(i / 15) * 160, w:220, h:84}}); for(let i = 1; i < 150; i++) ops.push({k:"e", id:"pe" + i, data:{from:"p" + (i - 1), to:"p" + i, route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"}}); fn.commit(ops); fn.fit(false);`);
    const pdf = await p.evaluate(async () => { const f = window.__studio.fn, r = await f.schemePages("PDF"); const b = f.pdfFromJpegs(r.pages); const t = await b.text(); return {pages:r.pages.length, k:r.k, count:(t.match(/\/Type \/Page\b/g) || []).length, box:/MediaBox \[0 0 842 595\]/.test(t)}; });
    ok(pdf.pages > 1 && pdf.count === pdf.pages && pdf.box && 15 * pdf.k * 842 / 1754 >= 8, "PDF схеми на 150 блоків: кілька сторінок A4, текст ≥ 8 pt " + JSON.stringify(pdf));
    // шаблон проєкту зберігає аркуші й ролі
    await newProj("B6 шаблон");
    await T(`fn.saveSheets([{id:"sT2", name:"Як буде"}]); fn.saveRoles([{id:"rA", name:"Склад", color:"teal"}, {id:"rB", name:"Логіст", color:"amber"}]);
      const ops = []; for(const sh of ["", "sT2"]) for(let i = 0; i < 3; i++) ops.push({k:"n", id:"t" + sh + i, data:{type:"process", text:"Крок " + i, who:i ? "Логіст" : "Склад", x:i * 300, y:0, w:220, h:84, ...(sh ? {sheet:sh} : {})}}); fn.commit(ops, false, {keepSheet:true, force:true});`);
    await p.click("#eExport"); await p.click('#menu .mi:has-text("Зберегти як шаблон проєкту")'); await p.waitForSelector("#tdIn"); await p.fill("#tdIn", "Шаблон B6"); await p.click("#tdGo");
    const tid = await T(`const t = (S.templates || []).find(t => t.name === "Шаблон B6"); return t && t.id`);
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.click("#hNew"); await p.fill("#npName", "З шаблону"); await p.click(`[data-tpl="u:${tid}"]`); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
    await p.waitForFunction(() => window.__studio.S.allNodes.size >= 6, null, {timeout: 5000}).catch(() => {});
    const tp = await T(`const p = S.projects.get(S.pid), sh = fn.sheetsOf(p); return {sheets:sh.map(s => s.name), per:["", ...sh.map(s => s.id)].map(id => [...S.allNodes.values()].filter(n => (n.sheet || "") === id).length), roles:fn.rolesOf(p).map(r => r.name + ":" + r.color).sort().join(",")}`);
    ok(JSON.stringify(tp) === JSON.stringify({sheets:["Як буде"], per:[3, 3], roles:"Логіст:amber,Склад:teal"}), "новий проєкт із шаблону: 2 аркуші по 3 блоки й ролі " + JSON.stringify(tp));
    await p.click("#dFilter"); const fm = await p.evaluate(() => [...document.querySelectorAll("#menu .mi")].map(m => m.textContent.trim()));
    if(fm.includes("Склад")) await p.click('#menu .mi:has-text("Склад")');
    ok(fm.includes("Склад") && fm.includes("Логіст") && await T(`fn.renderNow(); return S.filter && S.filter.v === "Склад" && document.querySelectorAll('#gN [data-part=node][opacity]').length === 2`), "фільтр за роллю з шаблону працює");
    await T(`S.filter = null; fn.renderNow();`);
    // старий шаблон без аркушів — як раніше: лише основний аркуш
    await T(`S.templates.push({id:"tOld", kind:"project", name:"Старий", at:1, nodes:{o1:{type:"process", text:"a", x:0, y:0, w:220, h:84}, o2:{type:"process", text:"b", x:0, y:0, w:220, h:84, sheet:"sX"}}, edges:{}})`);
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.click("#hNew"); await p.fill("#npName", "Зі старого"); await p.click('[data-tpl="u:tOld"]'); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
    await p.waitForFunction(() => window.__studio.S.allNodes.size >= 1, null, {timeout: 5000}).catch(() => {});
    ok(await T(`return S.allNodes.size === 1 && S.allNodes.has("o1") && !fn.sheetsOf(S.projects.get(S.pid)).length`), "старий шаблон без аркушів створює проєкт лише з основним аркушем");
    // імпорт JSON: перед заміною видно, скільки блоків, аркушів і коментарів у копії
    await p.click("#eExport"); await p.click('#menu .mi:has-text("Імпорт JSON")'); await p.waitForSelector("#imT");
    await p.fill("#imT", JSON.stringify({kind:"studio-project", version:2, nodes:{a:{type:"process", text:"a", x:0, y:0, w:220, h:84}, b:{type:"process", text:"b", x:0, y:0, w:220, h:84, sheet:"sQ"}}, edges:{}, sheets:[{id:"sQ", name:"Q"}], comments:{c1:{node:"a", text:"?", at:1}}}));
    ok(/2 блоки на 2 аркушах, 1 коментар\. Аркуші, ролі й коментарі не скасовуються/.test(await p.evaluate(() => document.querySelector("#imSum").textContent)), "імпорт JSON: підсумок перед заміною схеми");
    await p.click("#imGo"); await p.waitForTimeout(200);
    ok(await T(`return S.allNodes.size === 2 && S.comments.size === 1 && fn.sheetsOf(S.projects.get(S.pid)).some(s => s.name === "Q")`), "імпорт JSON з діалогу: аркуш і коментар відновлено");
  }
  // --- B10: блоки, яких раніше не виконував жоден тест (помічник, версії, видалення назавжди, коментарі, аркуші, вирівнювання, список, задачі) ---
  {
    const clickMenu = async label => { await p.click(`#menu .mi:has-text("${label}")`); };
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.click("#hNew"); await p.fill("#npName", "Покриття B10"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
    await p.evaluate(() => document.querySelectorAll(".tour").forEach(e => e.remove()));
    const pidB = await T(`return S.pid`);
    await T(`fn.commit([{k:"n", id:"p1", data:{type:"process", text:"Перший", who:"", x:0, y:0, w:200, h:80}}, {k:"n", id:"p2", data:{type:"process", text:"Другий", who:"", x:300, y:60, w:200, h:80}}, {k:"n", id:"p3", data:{type:"process", text:"Третій", who:"", x:620, y:140, w:200, h:120}}])`);
    // помічник Claude: window.claude.sample — заглушка, що повертає готовий граф
    await p.evaluate(() => { const f = async () => ({text:"Суперечностей не знайдено, крок [p1] без виходу"}); f.json = async () => ({nodes:[{key:"s", type:"terminal", text:"Старт"}, {key:"q", type:"decision", text:"Є на складі?", who:"Склад"}, {key:"d", type:"process", text:"Відвантажити", who:"Логіст B10"}], edges:[{from:"s", to:"q"}, {from:"q", to:"d", label:"так"}]}); window.claude = {use:async n => { if(n !== "sample") throw new Error("no " + n); return f; }}; });
    await p.click("#eAI"); await p.waitForSelector("#aiT"); await p.fill("#aiT", "Старт, перевірити склад, відвантажити"); await p.click("#aiGo");
    await p.waitForFunction(() => window.__studio.S.nodes.size === 6, null, {timeout:5000}).catch(() => {});
    ok(await T(`const ns = [...S.nodes.values()]; const d = ns.find(n => n.text === "Відвантажити"), q = ns.find(n => n.text === "Є на складі?"); const e = [...S.edges.values()].find(e => e.label === "так"); return ns.length === 6 && d && d.who === "Логіст B10" && q.type === "decision" && e && e.from && e.to && e.route === "elbow" && e.fromSide === "auto"`), "помічник: граф із заглушки вставлено (6 блоків, стрілка «так» з типовими властивостями)");
    ok(await T(`const r = fn.rolesOf(S.projects.get(S.pid)).map(r => r.name); return r.includes("Склад") && r.includes("Логіст B10")`), "помічник: нові ролі додано до проєкту (ensureRoles)");
    await p.click("#eAI"); await p.waitForSelector("#aiMode"); await p.click('#aiMode [data-v="check"]'); await p.click("#aiGo");
    await p.waitForFunction(() => /Суперечностей не знайдено/.test((document.querySelector("#aiOut") || {}).textContent || ""), null, {timeout:5000}).catch(() => {});
    ok(await p.evaluate(() => /Суперечностей не знайдено/.test(document.querySelector("#aiOut").textContent) && !!document.querySelector("#aiOut [data-goto], #aiOut button, #aiOut a")), "помічник: режим «суперечності» показує відповідь з посиланням на блок");
    await p.keyboard.press("Escape"); await p.evaluate(() => { delete window.claude; });
    // версії: зберегти, змінити, відновити, скасувати відновлення
    await p.click("#eVersions"); await p.fill("#vName", "До змін B10"); await p.click("#vSave"); await p.waitForTimeout(300);
    ok(await T(`return S.versions.some(v => v.name === "До змін B10")`), "версію збережено");
    await p.keyboard.press("Escape");
    await T(`fn.commit([{k:"n", id:"p1", data:{...S.nodes.get("p1"), text:"Змінено після версії"}}, {k:"n", id:"p9", data:{type:"process", text:"Зайвий", who:"", x:0, y:400, w:200, h:80}}])`);
    await p.click("#eVersions"); const vb = '.vitem:has-text("До змін B10") [data-v]'; await p.click(vb); await p.click(vb);
    await p.waitForFunction(() => { const n = window.__studio.S.nodes.get("p1"); return n && n.text === "Перший"; }, null, {timeout:5000}).catch(() => {});
    ok(await T(`return S.nodes.get("p1").text === "Перший" && !S.nodes.has("p9") && S.nodes.size === 6`), "версію відновлено: зміни після неї зникли");
    await T(`fn.undo()`); await p.waitForTimeout(150);
    ok(await T(`return S.nodes.get("p1").text === "Змінено після версії" && S.nodes.has("p9")`), "відновлення версії скасовується Ctrl+Z");
    await T(`fn.commit([{k:"n", id:"p9", data:null}])`);
    // коментар: додати й позначити вирішеним
    await T(`fn.selectOnly(["p2"])`); await p.keyboard.press("c"); await p.waitForSelector("#cIn"); await p.fill("#cIn", "Хто погоджує?"); await p.click("#cSend"); await p.waitForTimeout(150);
    ok(await T(`const c = [...S.comments.values()].find(c => c.node === "p2"); return !!c && c.text === "Хто погоджує?" && !c.resolved`), "коментар додано");
    await p.click("#cList [data-cres]"); await p.waitForTimeout(150);
    ok(await T(`const c = [...S.comments.values()].find(c => c.node === "p2"); return c.resolved === true && !(S.ccount.get("p2"))`), "коментар позначено вирішеним, лічильник зник");
    // задача: діалог із плаваючої панелі
    await T(`fn.selectOnly(["p3"]); fn.renderNow()`); await p.waitForTimeout(100); await p.click('#ftb [data-f="more"]'); await clickMenu("Зробити задачею"); await p.waitForSelector("#tkWho");
    await p.fill("#tkWho", "Олена"); await p.fill("#tkDue", "2026-12-01"); await p.click("#tkGo"); await p.waitForTimeout(150);
    ok(await T(`const t = S.nodes.get("p3").task; return t && t.who === "Олена" && t.due === "2026-12-01" && t.done === false`), "діалог задачі: відповідальний і дедлайн збережено");
    // вирівнювання й порядок шарів
    await T(`fn.selectOnly(["p1", "p2", "p3"]); fn.renderInspector(true)`); await p.waitForTimeout(100);
    await p.click('#insp [data-align="t"]'); await p.waitForTimeout(100);
    ok(await T(`return ["p1","p2","p3"].every(id => S.nodes.get(id).y === 0)`), "вирівнювання за верхом");
    await p.click('#insp [data-align="dh"]'); await p.waitForTimeout(100);
    ok(await T(`const q = ["p1","p2","p3"].map(id => S.nodes.get(id)).sort((x, y) => x.x - y.x); return Math.abs((q[1].x - q[0].x - q[0].w) - (q[2].x - q[1].x - q[1].w)) <= 1`), "розподіл по горизонталі: однакові проміжки");
    await T(`fn.selectOnly(["p1"]); fn.renderInspector(true)`); await p.waitForTimeout(100); await p.click("#iFront");
    ok(await T(`const z = S.nodes.get("p1").z || 0; return [...S.nodes.values()].every(n => n === S.nodes.get("p1") || (n.z || 0) < z)`), "«На передній план»: блок вище за всі");
    await p.click("#iBack");
    ok(await T(`const z = S.nodes.get("p1").z || 0; return [...S.nodes.values()].every(n => n === S.nodes.get("p1") || (n.z || 0) > z)`), "«На задній план»: блок нижче за всі");
    // список кроків → ланцюжок (контекстне меню полотна)
    await T(`fn.selectOnly([])`);
    const bx = await p.evaluate(() => { const r = document.querySelector("#svg").getBoundingClientRect(); return [r.x + r.width - 120, r.y + r.height - 120]; });
    await p.mouse.click(bx[0], bx[1], {button:"right"}); await clickMenu("Вставити список кроків"); await p.waitForSelector("#plT");
    await p.fill("#plT", "1. Прийняти заявку\n- Перевірити залишок?\n• Відвантажити"); await p.click("#plGo"); await p.waitForTimeout(200);
    ok(await T(`const ns = [...S.nodes.values()]; const n1 = ns.find(n => n.text === "Прийняти заявку"), n2 = ns.find(n => n.text === "Перевірити залишок?"), n3 = ns.find(n => n.text === "Відвантажити"); if(!n1 || !n2 || !n3) return false; const es = [...S.edges.values()]; return n2.type === "decision" && es.filter(e => e.fromSide === "bottom" && e.toSide === "top" && e.route === "elbow").length >= 2 && es.some(e => e.label === "так")`), "список кроків став ланцюжком: маркери прибрано, «?» — рішення, гілка «так»");
    // аркуш: перейменувати й видалити
    await p.click("#shAdd"); await p.click("text=Порожній аркуш"); await p.waitForSelector("#modal input"); await p.fill("#modal input", "Чернетка"); await p.click("#modal .btn.primary");
    await p.waitForFunction(() => window.__studio.S.sheet !== ""); const shId = await T(`return S.sheet`);
    await T(`fn.commit([{k:"n", id:"sh1", data:{type:"process", text:"На чернетці", who:"", x:0, y:0, w:200, h:80}}])`);
    await p.click("#shMore"); await clickMenu("Перейменувати"); await p.waitForSelector("#tdIn"); await p.fill("#tdIn", "Як буде B10"); await p.click("#tdGo"); await p.waitForTimeout(150);
    ok(await T(`return fn.sheetsOf(S.projects.get(S.pid)).find(s => s.id === a[0]).name === "Як буде B10" && [...document.querySelectorAll("#sheets [role=tab]")].some(t => t.textContent.includes("Як буде B10"))`, shId), "аркуш перейменовано");
    await p.click("#shMore"); await clickMenu("Видалити аркуш"); await p.waitForSelector("#shDel"); await p.click("#shDel"); await p.waitForTimeout(200);
    ok(await T(`return S.sheet === "" && !fn.sheetsOf(S.projects.get(S.pid)).some(s => s.id === a[0]) && !S.allNodes.has("sh1")`, shId), "аркуш видалено разом із його блоками, відкрито основний");
    // видалення назавжди: у сховищі не лишається жодного документа проєкту (сирот)
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.waitForTimeout(400);
    await p.click(`[data-more="${pidB}"]`); await clickMenu("Видалити"); await p.click("#dlGo"); await p.waitForTimeout(200);
    await p.click("[data-hv=trash]"); await p.click(`[data-more="${pidB}"]`); await clickMenu("Видалити назавжди"); await p.click("#dlGo");
    await p.waitForFunction(() => !window.__studio.pending, null, {timeout:8000}).catch(() => {});
    const left = await p.evaluate(async pid => { const DB = window.__studio.DB, out = {}; for(const c of ["nodes", "edges", "versions", "verdata", "comments", "log", "logring", "votes", "files", "filedata"]){ const sn = await DB.collection(`projects/${pid}/${c}`).get(); if(sn.docs.length) out[c] = sn.docs.length; } const pr = await DB.collection("projects").get(); out.project = pr.docs.some(d => d.id === pid); return out; }, pidB);
    ok(JSON.stringify(left) === JSON.stringify({project:false}), "видалення назавжди: проєкт і всі його підколекції зникли зі сховища " + JSON.stringify(left));
  }
  // глобальне перехоплення помилок: помилка в setTimeout і невідхоплене відхилення потрапляють у __studio.errors, сповіщення — одне
  ok(await p.evaluate(() => window.__studio.errors.length) === 0, "жодної необробленої помилки за весь сценарій " + JSON.stringify(await p.evaluate(() => window.__studio.errors.slice(0, 3))));
  await p.evaluate(() => { setTimeout(() => { throw new Error("B10 навмисна помилка"); }, 0); Promise.reject(new Error("B10 навмисне відхилення")); setTimeout(() => { throw new Error("B10 друга помилка"); }, 5); });
  await p.waitForTimeout(150);
  const gerr = await p.evaluate(() => ({e:window.__studio.errors.map(x => x.kind + ":" + x.message), t:document.querySelector("#toast").textContent}));
  ok(gerr.e.includes("error:B10 навмисна помилка") && gerr.e.includes("rejection:B10 навмисне відхилення") && gerr.e.includes("error:B10 друга помилка") && /Сталася помилка — оновіть сторінку/.test(gerr.t), "помилки з setTimeout і Promise — у __studio.errors, показано одне сповіщення " + JSON.stringify(gerr));
  for(let i = errs.length - 1; i >= 0; i--) if(/B10 навмисн|B10 друга/.test(errs[i])) errs.splice(i, 1);
  await T(`fn.hideToast()`);
  const werr = await p.evaluate(() => window.__studio.writeErrors.slice());
  ok(werr.length === 0, "жоден запис не відхилено сховищем" + (werr.length ? ": " + JSON.stringify(werr.slice(0, 5)) : ""));
  // відхилена сховищем зміна не ховає палітру і не вмикає «лише перегляд»
  await T(`const w = console.warn; console.warn = () => {}; fn.onWriteErr({code:"invalid_argument", message:"test"}); console.warn = w;`);
  await p.waitForTimeout(200);
  ok(await T(`return !document.body.classList.contains("ro") && getComputedStyle(document.querySelector("#pal")).display !== "none"`), "після відхиленої зміни палітра фігур лишається");
  console.log("помилки:", errs.length ? errs : "немає");
  await br.close(); process.exit(fail || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

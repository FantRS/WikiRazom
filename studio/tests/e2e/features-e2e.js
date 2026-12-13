// Нові можливості (B9): пошук по аркушах, палітра команд, кроки з клавіатури, перевірка схеми, вставка в стрілку,
// масове редагування, шаблони, дії з аватаром (дві вкладки на сервері), переходи між аркушами. node tests/e2e/features-e2e.js
const fs = require("fs"), path = require("path"), os = require("os");
const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
let fail = 0;
const ok = (c, name, info) => { console.log((c ? "✓ " : "✗ ") + name + (!c && info ? "  — " + info : "")); if(!c) fail++; };
const N = (id, type, text, x, y, extra) => ({k:"n", id, data:{type, text, who:"", x, y, w:type === "decision" ? 200 : 220, h:type === "decision" ? 120 : 84, ...(extra || {})}});
const E = (id, from, to, label, extra) => ({k:"e", id, data:{from, to, label:label || "", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto", ...(extra || {})}});
async function launch(){
  const br = await chromium.launch();
  const ctx = await br.newContext({viewport:{width:1440, height:900}});
  await ctx.route(/dagre/, r => r.fulfill({contentType:"application/javascript", body:fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", e => errs.push("PE " + e.message));
  await p.goto("file://" + PATHS.artifact); await p.waitForSelector("#home:not([hidden])");
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  const newProject = async (name, tpl) => { if(await p.$("#editor:not([hidden])")){ await p.keyboard.press("Escape"); await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); } await p.click("#hNew"); await p.fill("#npName", name); if(tpl) await p.click(`[data-tpl="${tpl}"]`); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(500); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove())); };
  const blur = () => p.evaluate(() => { document.activeElement && document.activeElement.blur(); document.querySelector("#svg").focus(); });
  return {br, p, T, errs, newProject, blur};
}
(async () => {
  const {br, p, T, errs, newProject, blur} = await launch();
  // ---------- 1) пошук по всіх аркушах ----------
  await newProject("Пошук");
  await T(`fn.commit(a[0]); fn.saveSheets([{id:"sX", name:"Як буде"}]); fn.switchSheet("sX"); fn.commit([{k:"n", id:"x1", data:{type:"process", text:"Автоматичне резервування", x:0, y:0, w:220, h:84}}]); fn.switchSheet(""); fn.fit(false, null, true);`,
    [N("a", "process", "Прийняти товар", 0, 0), N("b", "decision", "Є місце?", 10, 200), N("c", "process", "Розмістити", 0, 420, {fields:{system:"WMS", doc:"Акт"}}), E("e1", "a", "b"), E("e2", "b", "c", "так")]);
  await T(`S.comments.set("cm1", {node:"a", text:"Хто дзвонить у магазин?", at:Date.now()})`);
  const sr = async q => { await p.fill("#sq", q); await p.waitForTimeout(80); return p.evaluate(() => [...document.querySelectorAll("#sres [data-hit]")].map(b => ({k:b.dataset.k, id:b.dataset.hit, t:b.textContent, mark:!!b.querySelector("mark")}))); };
  await blur(); await p.keyboard.press("Control+f"); await p.waitForSelector("#sq");
  let r = await sr("резерв");
  ok(r.length === 1 && r[0].id === "x1" && /Як буде/.test(r[0].t) && r[0].mark, "пошук: блок з іншого аркуша з позначкою аркуша і <mark>", JSON.stringify(r));
  r = await sr("wms"); ok(r.length === 1 && r[0].id === "c" && /WMS/.test(r[0].t), "пошук: значення поля даних (WMS)", JSON.stringify(r));
  r = await sr("так"); ok(r.some(x => x.k === "e" && x.id === "e2" && /підпис стрілки/.test(x.t)), "пошук: підпис стрілки «так»", JSON.stringify(r));
  r = await sr("дзвонить"); ok(r.length === 1 && r[0].k === "c" && /коментар/.test(r[0].t), "пошук: текст коментаря", JSON.stringify(r));
  await sr("резерв"); await p.keyboard.press("Enter"); await p.waitForTimeout(400);
  ok(await T(`return S.sheet === "sX" && S.sel.has("x1")`), "пошук: Enter переходить на аркуш блока й виділяє його");
  await blur(); await p.keyboard.press("Control+f"); await p.waitForSelector("#sq"); await sr("так"); await p.keyboard.press("ArrowDown").catch(() => {});
  r = await p.evaluate(() => [...document.querySelectorAll("#sres [data-hit]")].findIndex(b => b.dataset.k === "e"));
  for(let i = 0; i < r; i++) await p.keyboard.press("ArrowDown");
  await p.evaluate(() => { const o = [...document.querySelectorAll("#sres [data-hit]")].find(b => b.dataset.k === "e"); o.click(); }); await p.waitForTimeout(400);
  ok(await T(`return S.sheet === "" && S.selEdge === "e2"`), "пошук: вибір стрілки — назад на основний аркуш і стрілку виділено");
  // ---------- 2) палітра команд і довідка з реєстру ----------
  await blur(); await p.keyboard.press("Control+k"); await p.waitForSelector("#qsIn");
  await p.keyboard.type("версі"); await p.waitForTimeout(100); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
  ok(await p.evaluate(() => !!document.querySelector("#modal:not([hidden]) #vName") && document.activeElement.id === "vName"), "Ctrl+K → «версі» → Enter: відкрито збереження версії");
  await p.keyboard.press("Escape");
  await blur(); await p.keyboard.press("Control+k"); await p.waitForSelector("#qsIn"); await p.keyboard.type("резерв"); await p.waitForTimeout(100);
  const sec = await p.evaluate(() => [...document.querySelectorAll("#qsL .mh")].map(x => x.textContent));
  ok(sec.includes("Перейти"), "палітра команд: розділ «Перейти» з блоками всіх аркушів", sec.join(","));
  await p.keyboard.press("Escape");
  await blur(); await p.keyboard.press("Control+k"); await p.waitForSelector("#qsIn");
  ok(await p.evaluate(() => document.querySelector("#qsL .mh").textContent === "Нещодавні" && /версі/i.test(document.querySelector("#qsL [data-ci]").textContent)), "палітра команд: нещодавні дії — першими");
  await p.keyboard.press("Escape");
  await T(`fn.openHelp()`); await p.waitForSelector(".krow");
  const miss = await p.evaluate(() => { const rows = [...document.querySelectorAll(".krow")].map(r => r.firstElementChild.textContent); return window.__studio.ACTIONS.filter(a => a.key && !rows.includes(a.label)).map(a => a.id); });
  ok(!miss.length, "довідка містить кожну дію реєстру з клавішею", miss.join(","));
  await p.keyboard.press("Escape");
  // ---------- 3) кроки з клавіатури ----------
  await T(`fn.selectOnly(["c"])`); await blur(); const n0 = await T(`return S.nodes.size`);
  await p.keyboard.press("Tab"); await p.waitForTimeout(200);
  const tb = await T(`const id = [...S.sel][0], n = S.nodes.get(id), c = S.nodes.get("c"); return {n:S.nodes.size, edit:S.editing && S.editing.id === id, below:n && n.y > c.y + c.h, edge:[...S.edges.values()].some(e => e.from === "c" && e.to === id), inStage:document.querySelector("#stage").contains(document.activeElement), id}`);
  ok(tb.n === n0 + 1 && tb.edit && tb.below && tb.edge && tb.inStage, "Tab: новий крок нижче, одразу редагування, фокус лишається на полотні", JSON.stringify(tb));
  await p.keyboard.type("Відвантажити"); await p.keyboard.press("Escape"); await p.waitForTimeout(150);
  ok(await p.evaluate(() => document.activeElement && document.activeElement.id === "svg"), "після Esc фокус — на полотні");
  await T(`fn.selectOnly(["c"])`); await blur(); await p.keyboard.press("Alt+ArrowDown"); await p.waitForTimeout(100);
  ok(await T(`return [...S.sel][0] === a[0]`, tb.id), "Alt+↓ виділяє наступний блок");
  await p.keyboard.press("Alt+ArrowUp"); await p.waitForTimeout(100); await p.keyboard.press("Alt+ArrowUp"); await p.waitForTimeout(100);
  ok(await T(`return S.sel.has("b")`), "Alt+↑ — назад по потоку (через вхідні стрілки)");
  const x0 = await T(`return S.nodes.get("b").x`); await p.keyboard.press("ArrowRight"); await p.waitForTimeout(80);
  ok(await T(`return S.nodes.get("b").x`) === x0 + 8, "звичайна стрілка й далі посуває блок");
  await p.keyboard.press("Control+ArrowRight"); await p.waitForTimeout(200);
  const cr = await T(`const id = [...S.sel][0], n = S.nodes.get(id), b = S.nodes.get("b"); return {right:n.x > b.x + b.w, edge:[...S.edges.values()].find(e => e.from === "b" && e.to === id)}`);
  ok(cr.right && cr.edge && cr.edge.label === "ні", "Ctrl+→ від рішення: крок праворуч із підписом «ні»", JSON.stringify(cr));
  await p.keyboard.press("Escape");
  // ---------- 4) перевірка схеми ----------
  await newProject("Перевірка");
  await T(`fn.commit(a[0]); fn.fit(false, null, true);`, [N("s", "terminal", "Старт", 400, 0, {w:200, h:60}), N("d", "decision", "Є на складі?", 410, 140), N("x", "process", "Зібрати", 400, 340, {who:"Склад"}), N("y", "process", "Сам", 1200, 900), N("z", "process", "Накладка", 1300, 920), E("e1", "s", "d"), E("e2", "d", "x"), E("e3", "y", "z", "", {style:"dotted"})]);
  await T(`fn.saveRoles([{id:"r1", name:"Менеджер", color:"blue"}])`); await p.waitForTimeout(500);
  ok(await p.evaluate(() => { const b = document.querySelector("#dCheck .badge"); return !b.hidden && +b.textContent >= 2; }), "лічильник перевірки на кнопці доку");
  await p.click("#dCheck"); await p.waitForSelector("#vpanel");
  const codes = await T(`return fn.validateScheme().map(i => i.code)`);
  ok(["decision_branches", "dead_end", "unknown_role", "overlap"].every(c => codes.includes(c)), "панель: рішення з однією гілкою, тупик, невідома роль, накладання", codes.join(","));
  ok(await p.evaluate(() => document.querySelectorAll("#vpanel .vp-i").length >= 4 && document.querySelectorAll("#gO .vdot").length >= 3), "панель показує проблеми, на блоках — позначки");
  await p.click("#vpanel .vp-go >> nth=0"); await p.waitForTimeout(100);
  ok(await T(`return S.sel.size >= 1`), "клік по проблемі виділяє блок");
  // ізольовані блоки y, z без виправлення — прибираємо, решту виправляємо кнопками
  await T(`fn.commit([{k:"n", id:"y", data:null}, {k:"n", id:"z", data:null}])`); await p.waitForTimeout(400);
  for(let i = 0; i < 8; i++){ if(!(await p.$("#vpanel [data-vfix]"))) break; await p.click("#vpanel [data-vfix] >> nth=0"); await p.waitForTimeout(450); }
  const left = await T(`return fn.validateScheme().map(i => i.code)`);
  ok(!left.length && await p.evaluate(() => document.querySelector("#dCheck .badge").hidden && /Проблем не знайдено/.test(document.querySelector("#vpanel").textContent)), "виправлення в один клік: проблем 0", left.join(","));
  ok(await T(`const o = [...S.edges.values()].filter(e => e.from === "d").map(e => e.label).sort().join(","); return o === "ні,так"`), "рішення: дві гілки «так» / «ні»");
  await p.keyboard.press("Escape"); await p.click("#dCheck").catch(() => {});
  // ---------- 5) вставка в стрілку ----------
  await newProject("Вставка");
  await T(`fn.commit(a[0]); S.view = {x:100, y:60, k:1}; fn.renderNow();`, [N("A", "process", "A", 300, 0), N("B", "process", "B", 300, 400), E("ab", "A", "B", "далі")]);
  const u0 = await T(`return S.undo.length`);
  const mid = await p.evaluate(() => { const r = document.querySelector("#svg").getBoundingClientRect(), S = window.__studio.S; return [r.left + S.view.x + 410 * S.view.k, r.top + S.view.y + 242 * S.view.k]; });
  const pb = await p.$('#pal [data-shape="process"]'); const bb = await pb.boundingBox();
  await p.mouse.move(bb.x + bb.width/2, bb.y + bb.height/2); await p.mouse.down(); await p.mouse.move(bb.x + 40, bb.y + 30, {steps:3}); await p.mouse.move(mid[0], mid[1], {steps:8}); await p.waitForTimeout(100);
  ok(await T(`return S.dropHL === "ab"`), "фігура з панелі над стрілкою — стрілку підсвічено");
  await p.mouse.up(); await p.waitForTimeout(300); await p.keyboard.press("Escape");
  const ins = await T(`const es = [...S.edges.values()], nid = [...S.nodes.keys()].find(k => k !== "A" && k !== "B"), n = S.nodes.get(nid); return {n:S.nodes.size, e:es.length, a:es.find(e => e.from === "A" && e.to === nid), b:es.find(e => e.from === nid && e.to === "B"), old:S.edges.has("ab"), undo:S.undo.length, cx:n && n.x + n.w/2}`);
  ok(ins.n === 3 && ins.e === 2 && ins.a && ins.b && !ins.old && ins.a.label === "далі" && ins.undo === u0 + 1 && ins.cx === 410, "«Процес» на стрілку A→B: A→N→B одним записом, підпис збережено, блок по осі стрілки", JSON.stringify(ins));
  await T(`fn.undo()`); await p.waitForTimeout(100);
  ok(await T(`return S.nodes.size === 2 && S.edges.has("ab")`), "одне Ctrl+Z повертає A→B");
  // перетягування наявного блока без стрілок на стрілку
  await T(`fn.commit(a[0]); fn.renderNow();`, [N("C", "process", "C", 800, 200)]);
  const cpos = await p.evaluate(() => { const g = document.querySelector('#gN [data-id="C"]').getBoundingClientRect(); return [g.x + g.width/2, g.y + g.height/2]; });
  await p.mouse.move(cpos[0], cpos[1]); await p.mouse.down(); await p.mouse.move(cpos[0] - 100, cpos[1], {steps:4}); await p.mouse.move(mid[0], mid[1], {steps:8}); await p.mouse.up(); await p.waitForTimeout(300);
  ok(await T(`const es = [...S.edges.values()]; return es.length === 2 && es.some(e => e.from === "A" && e.to === "C") && es.some(e => e.from === "C" && e.to === "B")`), "наявний блок без стрілок, відпущений на стрілку, вставляється в потік");
  // ---------- 6) масове редагування ----------
  await newProject("Масове");
  await T(`fn.commit(a[0]); fn.fit(false, null, true); fn.selectOnly(["m1", "m2", "m3"]);`, [N("m1", "process", "1", 0, 0, {fields:{system:"1С", doc:"Замовлення"}}), N("m2", "process", "2", 300, 0, {fields:{system:"1С", doc:"ТТН"}}), N("m3", "decision", "3", 600, 0)]);
  await p.waitForSelector("#iFsla");
  ok(await p.evaluate(() => document.querySelector("#iFdoc").placeholder === "Різні" && document.querySelector("#iFdoc").value === "" && document.querySelector("#iFsystem").placeholder === "Різні"), "кілька блоків: різні значення — порожнє поле «Різні»");
  await p.fill("#iFsla", "4 год"); await p.press("#iFsla", "Tab"); await p.waitForTimeout(200);
  const bulk = await T(`return ["m1", "m2", "m3"].map(id => S.nodes.get(id).fields)`);
  ok(bulk.every(f => f && f.sla === "4 год") && bulk[0].doc === "Замовлення" && bulk[1].doc === "ТТН" && bulk[0].system === "1С", "SLA «4 год» на 3 блоки, інші поля збережено", JSON.stringify(bulk));
  await p.click('#insp [data-type="io"]'); await p.waitForTimeout(150);
  ok(await T(`return ["m1", "m2", "m3"].every(id => S.nodes.get(id).type === "io")`), "тип фігури для всіх вибраних");
  await p.click('#insp [data-icon="i_truck"]'); await p.waitForTimeout(150);
  ok(await T(`return ["m1", "m2", "m3"].every(id => S.nodes.get(id).icon === "i_truck")`), "іконка для всіх вибраних");
  await p.click('#insp [data-icon=""]'); await p.waitForTimeout(150);
  ok(await T(`return ["m1", "m2", "m3"].every(id => !("icon" in S.nodes.get(id)))`), "«Без іконки» прибирає поле");
  await p.click("#iTaskAll"); await p.fill("#tkWho", "Комірник"); await p.click("#tkGo"); await p.waitForTimeout(150);
  ok(await T(`return ["m1", "m2", "m3"].every(id => S.nodes.get(id).task && S.nodes.get(id).task.who === "Комірник")`), "«Задача для всіх»");
  await T(`fn.commit(a[0]); fn.selectOnly(["k1"])`, [N("k1", "process", "k1", 0, 300), N("k2", "process", "k2", 300, 300), N("k3", "terminal", "k3", 600, 300)]);
  await blur(); await p.keyboard.press("Control+Shift+a"); await p.waitForTimeout(100);
  ok(await T(`return S.sel.size === 2 && S.sel.has("k1") && S.sel.has("k2")`), "Ctrl+Shift+A: усі блоки того самого типу");
  await T(`fn.commit([{k:"n", id:"k1", data:{...S.nodes.get("k1"), who:"Склад"}}, {k:"n", id:"k3", data:{...S.nodes.get("k3"), who:"Склад"}}]); fn.selectOnly(["k1"]); fn.selectSimilar("who")`);
  ok(await T(`return S.sel.size === 2 && S.sel.has("k3")`), "«Виділити схожі» за роллю");
  // ---------- 7) шаблони ----------
  await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.click("#hNew");
  ok(await p.evaluate(() => [...document.querySelectorAll("#modal h3.lbl")].map(h => h.textContent).join(",") === "Базові,Логістика"), "шаблони згруповано за розділами");
  await p.keyboard.press("Escape");
  await newProject("Доріжки", "lanes");
  const ln = await T(`return {roles:fn.rolesOf(S.projects.get(S.pid)).map(r => r.name), who:[...S.nodes.values()].filter(n => n.type !== "zone").map(n => n.who)}`);
  ok(ln.roles.join(",") === "Менеджер,Система,Склад" && ln.who.every(Boolean), "доріжки: ролі проєкту й відповідальні на кроках", JSON.stringify(ln));
  await p.click("#dFilter"); await p.click('#menu .mi:has-text("Склад")'); await p.waitForTimeout(150);
  ok(await T(`return S.filter && S.filter.k === "who" && S.filter.v === "Склад"`), "фільтр за роллю працює з шаблону");
  await T(`fn.clearDim && 0`); await p.keyboard.press("Escape");
  for(const tp of ["rc_receive", "rc_ship", "rc_move", "store_return", "inventory"]){
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await newProject("Т " + tp, tp);
    const t = await T(`const ns = [...S.nodes.values()]; return {roles:fn.rolesOf(S.projects.get(S.pid)).map(r => r.name).join(","), q:ns.some(n => n.type === "question"), d:[...S.edges.values()].map(e => e.label).filter(Boolean).sort().join(","), f:ns.filter(n => n.type === "process").every(n => n.who && n.fields), iss:fn.validateScheme().filter(i => i.level !== "info").map(i => i.code)}`);
    ok(t.roles === "Менеджер,Комірник,Водій,1С" && t.q && t.d === "ні,так" && t.f && !t.iss.length, "шаблон " + tp + ": ролі, питання, так/ні, дані процесу, без попереджень", JSON.stringify(t));
  }
  // ---------- 9) переходи між аркушами ----------
  await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await newProject("Переходи");
  await T(`fn.saveSheets([{id:"sR", name:"Повернення"}]); fn.commit(a[0]); fn.switchSheet("sR"); fn.commit(a[1]); fn.switchSheet(""); fn.fit(false, null, true);`,
    [N("st", "terminal", "Старт", 0, 0, {w:200, h:60}), N("L", "process", "Повернути", 0, 160), E("q1", "st", "L")], [N("T", "process", "Прийняти повернення", 0, 0), N("T2", "terminal", "Кінець", 0, 200, {w:200, h:60}), E("q2", "T", "T2")]);
  ok(await T(`return fn.validateScheme().some(i => i.code === "dead_end" && i.nodes.includes("L"))`), "без переходу «Повернути» — тупик");
  await T(`fn.selectOnly(["L"]); S.itab = "details"; fn.renderInspector(true)`); await p.click("#iPickSheet"); await p.click('#menu .mi:has-text("Повернення")'); await p.click('#menu .mi:has-text("Прийняти повернення")'); await p.waitForTimeout(200);
  ok(await T(`return S.nodes.get("L").link === "node:T"`), "«Перехід на аркуш…» → блок: link = node:<id>");
  ok(await p.evaluate(() => /→ «Прийняти повернення»/.test(document.querySelector('#gN [data-id="L"]').textContent)), "значок на блоці: → «Прийняти повернення»");
  ok(await T(`return !fn.validateScheme().some(i => i.code === "dead_end" && i.nodes.includes("L"))`), "з переходом — не тупик");
  await p.evaluate(() => { const b = document.querySelector('#gN [data-part="link"][data-id="L"]').getBoundingClientRect(); window.__lp = [b.x + b.width/2, b.y + b.height/2]; });
  const lp = await p.evaluate(() => window.__lp); await p.mouse.click(lp[0], lp[1]); await p.waitForTimeout(400);
  ok(await T(`return S.sheet === "sR" && S.sel.has("T")`), "клік по переходу: аркуш «Повернення», ціль виділено");
  ok(await p.evaluate(() => /Сюди веде: «Повернути»/.test(document.querySelector('#gN [data-id="T"]').textContent)), "ціль показує «Сюди веде: …»");
  // текст цілі потрапляє в значок екранованим
  await T(`fn.commit([{k:"n", id:"T", data:{...S.nodes.get("T"), text:"<img src=x onerror=window.__xss=1>"}}]); fn.switchSheet(""); fn.renderNow();`); await p.waitForTimeout(150);
  ok(await p.evaluate(() => !document.querySelector("#gN img") && !window.__xss && /→ «<img/.test(document.querySelector('#gN [data-part="link"][data-id="L"]').textContent)), "текст цілі в значку переходу екрановано");
  await T(`fn.commit([{k:"n", id:"L", data:{...S.allNodes.get("L"), link:"sheet:sR"}}], false, {keepSheet:true})`);
  await T(`fn.switchSheet(""); fn.followLink(S.nodes.get("L"))`); await p.waitForTimeout(200);
  ok(await T(`return S.sheet === "sR"`), "перехід на аркуш (sheet:<id>)");
  // ---------- рев'ю B9: регресії ----------
  await newProject("Рев'ю B9");
  await T(`fn.commit(a[0]); S.view = {x:100, y:60, k:1}; fn.renderNow(); fn.selectOnly(["Z"]);`, [N("Z", "zone", "Зона", 1200, 0, {w:500, h:300}), N("Q", "question", "Питання?", 300, 0), N("B", "process", "B", 300, 400), E("qb", "Q", "B", "", {style:"dotted", arrow:"none"}), N("C", "process", "C", 900, 500)]);
  await blur(); await p.keyboard.press("Tab"); await p.keyboard.press("Control+ArrowDown"); await p.waitForTimeout(150);
  ok(await T(`return S.nodes.size === 4 && S.edges.size === 1`), "Tab / Ctrl+↓ на зоні не створюють зону зі стрілкою");
  await T(`fn.selectOnly(["C"])`); await blur(); await p.keyboard.press("Control+k"); await p.waitForSelector("#qsIn"); await p.keyboard.type("сусід"); await p.waitForTimeout(100); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
  ok(!errs.length, "палітра команд не пропонує дій лише для довідки (без act)", errs.join(" | "));
  if(await p.$("#modal:not([hidden])")) await p.keyboard.press("Escape");
  await blur(); await p.keyboard.press("Control+k"); await p.waitForSelector("#qsIn"); await p.waitForTimeout(80);
  ok(await p.evaluate(() => [...document.querySelectorAll("#qsL .kbd")].every(k => !/[[\]]/.test(k.textContent))), "палітра: клавіші без квадратних дужок");
  await p.keyboard.press("Escape");
  const cpos2 = await p.evaluate(() => { const g = document.querySelector('#gN [data-id="C"]').getBoundingClientRect(); return [g.x + g.width/2, g.y + g.height/2]; });
  const mid2 = await p.evaluate(() => { const r = document.querySelector("#svg").getBoundingClientRect(), S = window.__studio.S; return [r.left + S.view.x + 410, r.top + S.view.y + 242]; });
  await p.mouse.move(cpos2[0], cpos2[1]); await p.mouse.down(); await p.mouse.move(cpos2[0] - 100, cpos2[1], {steps:4}); await p.mouse.move(mid2[0], mid2[1], {steps:8}); await p.mouse.up(); await p.waitForTimeout(300);
  ok(await T(`return S.edges.size === 1 && S.edges.has("qb")`), "блок, відпущений на пунктирну примітку, не вставляється в неї");
  await T(`fn.commit([{k:"n", id:"Q", data:null}, {k:"n", id:"Z", data:null}, {k:"n", id:"C", data:null}, {k:"n", id:"S0", data:{type:"terminal", text:"Старт", x:300, y:200, w:200, h:60}}, {k:"e", id:"sb", data:{from:"S0", to:"B", label:"", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"}}])`);
  await p.waitForTimeout(400); if(!(await p.$("#vpanel"))) await p.click("#dCheck"); await p.waitForSelector("#vpanel [data-vfix]");
  await p.dblclick("#vpanel [data-vfix] >> nth=0"); await p.waitForTimeout(400);
  ok(await T(`return [...S.nodes.values()].filter(n => n.text === "Кінець").length === 1`), "подвійний клік по виправленню додає «Кінець» лише раз");
  await p.click("#vpClose").catch(() => {});
  ok(!errs.length, "без помилок сторінки", errs.join(" | "));
  await br.close();

  // ---------- 8) аватари: дві вкладки, два користувачі (сервер) ----------
  const {createApp} = require(PATHS.app);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-b9-"));
  const app = createApp({dataDir:dir, env:{NODE_ENV:"production", BACKUP_HOUR:"off"}, log:{log(){}, error(){}}});
  await app.init(); await new Promise(r => app.server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const req = async (m, u, body, cookie) => { const r = await fetch(base + "/api/" + u, {method:m, headers:{"content-type":"application/json", origin:base, ...(cookie ? {cookie} : {})}, body:body ? JSON.stringify(body) : undefined}); return {status:r.status, cookie:(r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(";")[0]).join("; ")}; };
  const br2 = await chromium.launch(); const errs2 = [];
  try{
    const adm = (await req("POST", "auth/setup", {login:"admin", name:"Адмін", password:"Adm1n-Pass!"})).cookie;
    await req("POST", "admin/users", {login:"bob", name:"Боб", password:"Bob-Pass-123", role:"editor", access:"all"}, adm);
    const bob = (await req("POST", "auth/login", {login:"bob", password:"Bob-Pass-123"})).cookie;
    const page = async ck => { const ctx = await br2.newContext({viewport:{width:1280, height:800}}); await ctx.addCookies(ck.split("; ").map(c => { const i = c.indexOf("="); return {name:c.slice(0, i), value:c.slice(i + 1), url:base}; })); await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} }); const q = await ctx.newPage(); q.on("pageerror", e => errs2.push(e.message)); return q; };
    const A = await page(adm), B = await page(bob);
    await A.goto(base); await A.waitForSelector("#home:not([hidden])");
    await A.click("#hNew"); await A.fill("#npName", "Нарада"); await A.click("#npGo"); await A.waitForSelector("#editor:not([hidden])"); await A.waitForTimeout(400);
    await A.evaluate(() => { const {fn} = window.__studio; fn.saveSheets([{id:"s2", name:"Деталі"}]); fn.commit([{k:"n", id:"n1", data:{type:"process", text:"Тут", x:0, y:0, w:220, h:84}}]); });
    await A.waitForTimeout(500); const url = A.url();
    await B.goto(url); await B.waitForSelector("#editor:not([hidden])"); await B.waitForTimeout(600);
    await B.evaluate(() => { const {S, fn} = window.__studio; fn.switchSheet("s2"); S.nroom.presence({x:2400, y:1800, sh:"s2"}); });
    await A.waitForSelector("#eAvatars [data-av]", {timeout:6000});
    const bobBtn = await A.evaluate(() => [...document.querySelectorAll("#eAvatars [data-av]")].find(b => /Боб/.test(b.getAttribute("aria-label"))) ? true : false);
    ok(bobBtn, "аватар учасника — кнопка з ім'ям");
    await A.waitForFunction(() => window.__studio.S.peers.some(p => p.presence && p.presence.x === 2400), null, {timeout:5000});
    await A.evaluate(() => [...document.querySelectorAll("#eAvatars [data-av]")].find(b => /Боб/.test(b.getAttribute("aria-label"))).click());
    await A.click('#menu .mi:has-text("Перейти до учасника")'); await A.waitForTimeout(700);
    const v = await A.evaluate(() => { const {S} = window.__studio, r = document.querySelector("#svg").getBoundingClientRect(); return {sheet:S.sheet, cx:(r.width/2 - S.view.x)/S.view.k, cy:(r.height/2 - S.view.y)/S.view.k}; });
    ok(v.sheet === "s2" && Math.abs(v.cx - 2400) < 2 && Math.abs(v.cy - 1800) < 2, "«Перейти»: аркуш і курсор учасника в центрі", JSON.stringify(v));
    // стежити: B рухає перегляд — A повторює
    await A.evaluate(() => [...document.querySelectorAll("#eAvatars [data-av]")].find(b => /Боб/.test(b.getAttribute("aria-label"))).click());
    await A.click('#menu .mi:has-text("Стежити за переглядом")'); await A.waitForTimeout(200);
    await B.evaluate(() => window.__studio.fn.switchSheet("")); await B.waitForTimeout(500); await B.evaluate(() => { const {S, fn} = window.__studio; const r = document.querySelector("#svg").getBoundingClientRect(); S.view = {k:.5, x:r.width/2 - 700*.5, y:r.height/2 - 300*.5}; fn.renderNow(); window.dispatchEvent(new Event("resize")); });
    await A.waitForFunction(() => { const {S} = window.__studio, r = document.querySelector("#svg").getBoundingClientRect(); return S.sheet === "" && Math.abs(S.view.k - .5) < .01 && Math.abs((r.width/2 - S.view.x)/S.view.k - 700) < 3; }, null, {timeout:5000}).then(() => ok(true, "«Стежити»: аркуш, центр і масштаб учасника"), async () => ok(false, "«Стежити» за переглядом", JSON.stringify(await A.evaluate(() => { const {S} = window.__studio; return {f:S.followPeer, sh:S.sheet, v:S.view, peers:S.peers.map(p => ({peer:p.peer, same:p.sameTab, pr:p.presence}))}; }))));
    ok(await A.evaluate(() => /стежите за переглядом/.test(document.querySelector("#banner").textContent)), "банер стеження");
    await A.evaluate(() => document.querySelector("#svg").focus()); await A.keyboard.press("Escape");
    ok(await A.evaluate(() => !window.__studio.S.followPeer), "Esc припиняє стеження");
    // зібрати всіх: B отримує банер і може стежити
    await A.evaluate(() => [...document.querySelectorAll("#eAvatars [data-av]")][0].click()); await A.click('#menu .mi:has-text("Зібрати всіх до мене")');
    await B.waitForFunction(() => /збирає всіх/.test((document.querySelector("#banner") || {}).textContent || ""), null, {timeout:5000}).then(() => ok(true, "«Зібрати всіх до мене»: інші бачать банер"), () => ok(false, "банер «збирає всіх»"));
    await B.click('#banner button:has-text("Стежити")');
    ok(await B.evaluate(() => !!window.__studio.S.followPeer), "з банера — стеження за тим, хто збирає");
    ok(!errs2.length, "без помилок сторінки (сервер)", errs2.join(" | "));
  } finally { await br2.close(); await new Promise(r => app.server.close(r)); try{ await app.close && app.close(); }catch(e){} fs.rmSync(dir, {recursive:true, force:true}); }
  console.log(fail ? `ЗБОЇВ: ${fail}` : "УСЕ ЗЕЛЕНЕ"); process.exit(fail ? 1 : 0);
})().catch(e => { console.error("Error", e); process.exit(1); });

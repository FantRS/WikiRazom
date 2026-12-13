// Регресії шліфування інтерфейсу (B7): відступи сторінки, довідка клавіш, банери й тости, презентація, нижній аркуш на телефоні,
// панель властивостей, вставка поза екраном, поле редагування, «+» поза полотном, мін. ширина, зріст зони, пункти списку,
// банер фільтра, «Повернути» в тості, токени й значки, картки, імпорт. node tests/e2e/polish-e2e.js
const fs = require("fs"), path = require("path");
const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
const WRAPPED = path.join(require("os").tmpdir(), "studio-polish-" + process.pid + ".html");
fs.writeFileSync(WRAPPED, '<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + fs.readFileSync(PATHS.artifact, "utf8") + "</body></html>");
let fail = 0;
const ok = (c, name, info) => { console.log((c ? "✓ " : "✗ ") + name + (!c && info ? "  — " + info : "")); if(!c) fail++; };
async function launch(opts = {}){
  const br = await chromium.launch();
  const ctx = await br.newContext({viewport: opts.viewport || {width: 1440, height: 900}, hasTouch: !!opts.touch, isMobile: !!opts.mobile});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} });
  if(opts.mac) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", {get: () => "MacIntel"}));
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", e => errs.push("PE " + e.message));
  await p.goto("file://" + (opts.wrapped ? WRAPPED : PATHS.artifact));
  await p.waitForSelector("#home:not([hidden])");
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  const newProject = async (name, tap) => { await p[tap ? "tap" : "click"]("#hNew"); await p.fill("#npName", name); await p[tap ? "tap" : "click"]("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(500); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove())); };
  return {br, p, T, errs, newProject};
}
const N = (id, type, text, x, y, extra) => ({k:"n", id, data:{type, text, who:"", x, y, w:type === "decision" ? 200 : 220, h:type === "decision" ? 120 : 84, ...(extra || {})}});
const E = (id, from, to, label, extra) => ({k:"e", id, data:{from, to, label:label || "", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto", ...(extra || {})}});
(async () => {
  { // ---- комп'ютер ----
    const {br, p, T, errs, newProject} = await launch();
    await newProject("Шліфування");
    ok(await p.evaluate(() => getComputedStyle(document.body).marginTop === "0px" && document.documentElement.scrollHeight <= innerHeight), "сторінка без відступу body і без прокрутки");
    // 1) коментарі (C) не прокручують увесь застосунок
    await T(`fn.commit(a[0]); S.view = {x:40, y:40, k:1}; fn.renderNow(); fn.selectOnly(["a"]);`, [N("a", "process", "Крок", 100, 100)]);
    await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("c"); await p.waitForTimeout(500);
    ok(await p.evaluate(() => document.scrollingElement.scrollTop === 0 && document.querySelector("#editor header").getBoundingClientRect().top === 0 && !!document.querySelector("#cSec")), "коментарі (C): сторінка не зсувається, шапка на місці");
    // 2) довідка клавіш: рядки «назва ліворуч — клавіші праворуч», клавіші — kbd, пояснення — ні
    await p.keyboard.press("Escape"); await T(`fn.openHelp()`); await p.waitForSelector(".krow");
    const hk = await p.evaluate(() => { const rows = [...document.querySelectorAll(".krow")], d = document.querySelector("#modal .dlg");
      return {rows:rows.length, aligned:rows.every(r => { const [a, b] = r.children; return a.getBoundingClientRect().left < b.getBoundingClientRect().left && Math.abs(b.getBoundingClientRect().right - r.getBoundingClientRect().right) < 2; }),
        kbd:[...document.querySelectorAll(".krow kbd")].map(k => k.textContent), over:d.scrollWidth > d.clientWidth}; });
    ok(hk.rows > 20 && hk.aligned && !hk.over, "довідка клавіш: підписи ліворуч, клавіші праворуч, без горизонтальної прокрутки", JSON.stringify(hk).slice(0, 200));
    ok(hk.kbd.includes("Ctrl") && hk.kbd.includes("Esc") && !hk.kbd.some(k => /клік|колесо|тягнути/.test(k)), "довідка: справжні клавіші — kbd, пояснення — звичайний текст", hk.kbd.join(","));
    await p.keyboard.press("Escape");
    // 3) банер порівняння: один рядок, без нульових лічильників
    await T(`fn.commit(a[0]);`, [N("b", "process", "Другий", 400, 100), N("c", "process", "Третій", 700, 100)]);
    await T(`fn.saveVersion("v1")`); await p.waitForTimeout(100);
    await T(`fn.commit([{k:"n", id:"b", data:{...S.nodes.get("b"), text:"Змінено"}}])`);
    await T(`return fn.versionData(S.versions.find(v => v.name === "v1")).then(d => fn.startDiff({name:"v1", nodes:d.nodes}))`); await p.waitForTimeout(150);
    const bn = await p.evaluate(() => { const b = document.querySelector("#banner"), r = b.getBoundingClientRect(); return {h:r.height, w:r.width, text:b.textContent, chips:[...b.querySelectorAll(".chip")].map(c => c.textContent)}; });
    ok(bn.h < 50 && bn.chips.length === 1 && /1 змінено/.test(bn.chips[0]) && !/(^|\D)0 /.test(bn.text), "банер порівняння (1440): один рядок, лише ненульові лічильники", JSON.stringify(bn));
    await p.click('#banner button:has-text("Закрити порівняння")'); await p.waitForTimeout(100);
    // 4) банер фільтра з кількістю і «Скинути»
    await T(`fn.commit(a[0]);`, [N("q1", "question", "Питання?", 100, 400)]);
    await p.click("#dFilter"); await p.click("#menu >> text=Відкриті питання"); await p.waitForTimeout(150);
    const fb = await p.evaluate(() => { const b = document.querySelector("#banner"); return b && !b.hidden ? {kind:b.dataset.kind, text:b.textContent} : null; });
    ok(fb && fb.kind === "filter" && /Показано: відкриті питання · 1 з 4/.test(fb.text) && /Скинути/.test(fb.text), "фільтр: банер з кількістю і «Скинути»", JSON.stringify(fb));
    await p.click('#banner button:has-text("Скинути")'); await p.waitForTimeout(100);
    ok(await T(`return !S.filter && document.querySelector("#banner").hidden && document.querySelector("#dFilter").getAttribute("aria-pressed") === "false"`), "«Скинути» прибирає фільтр і банер");
    await T(`fn.selectOnly(["a"]); S.focusSet = null;`); await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("f"); await p.waitForTimeout(100);
    ok(await p.evaluate(() => /Фокус: шлях від «Крок»/.test(document.querySelector("#banner").textContent)), "фокус: банер «Фокус: шлях від …»");
    await p.keyboard.press("Escape"); await T(`fn.selectOnly([])`);
    // 5) тост «Повернути» після видалення; тост зникає на головній
    await T(`fn.selectOnly(["c"])`); await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("Delete"); await p.waitForTimeout(100);
    ok(await p.evaluate(() => !document.querySelector("#toast").hidden && !!document.querySelector("#toast .tb")), "видалення: у тості є «Повернути»");
    await p.click("#toast .tb"); await p.waitForTimeout(100);
    ok(await T(`return S.nodes.has("c")`), "«Повернути» відновлює видалений блок");
    // «Повернути» після іншої зміни не скасовує ту іншу зміну (лише підказка)
    await T(`fn.selectOnly(["c"])`); await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("Delete"); await p.waitForTimeout(100);
    await T(`fn.commit([{k:"n", id:"a", data:{...S.nodes.get("a"), text:"Крок2"}}])`); await p.click("#toast .tb"); await p.waitForTimeout(100);
    ok(await T(`return !S.nodes.has("c") && S.nodes.get("a").text === "Крок2" && /Ctrl[+]Z/.test(document.querySelector("#toast").textContent)`), "«Повернути» після новішої зміни не скасовує її, а підказує Ctrl+Z");
    await T(`fn.undo(); fn.undo();`); ok(await T(`return S.nodes.has("c") && S.nodes.get("a").text === "Крок"`), "Ctrl+Z двічі повертає обидві зміни");
    await T(`fn.toast("Перевірка")`);
    // 6) панель властивостей: вирівнювання і поля вміщаються
    await T(`fn.selectOnly(["a", "b"])`); await p.waitForTimeout(150);
    ok(await p.evaluate(() => { const a = document.querySelector(".aligns"), i = document.querySelector("#insp"); return a && a.scrollWidth <= a.clientWidth && i.scrollWidth <= i.clientWidth; }), "панель: кнопки вирівнювання вміщаються, без горизонтальної прокрутки");
    ok(await p.evaluate(() => /M8 10\.5V7\.5a4 4 0 0 1 8 0v3/.test(document.querySelector("#iLock").innerHTML)), "кілька блоків: кнопка «Заблокувати» зі значком замка");
    // 7) вставка: скопійоване поза екраном з'являється у видимій частині
    await T(`fn.selectOnly(["a"]); fn.copySel(); S.view = {x:-5000, y:-4000, k:1}; fn.renderNow(); fn.paste(); fn.renderNow();`); await p.waitForTimeout(450);
    ok(await p.evaluate(() => { const S = window.__studio.S, r = document.querySelector("#svg").getBoundingClientRect(); return [...S.sel].every(id => { const g = document.querySelector(`#gN [data-part=node][data-id="${id}"]`); if(!g) return false; const b = g.getBoundingClientRect(); return b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom; }); }), "вставка без місця: блоки видно на екрані");
    await T(`fn.undo(); S.view = {x:40, y:40, k:1}; fn.renderNow();`);
    // 8) поле редагування на дрібному масштабі: шрифт ≥ 14 px, ширина ≥ 220
    await T(`S.view = {x:40, y:40, k:.3}; fn.renderNow(); fn.selectOnly(["a"]);`); await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("Enter"); await p.waitForTimeout(100);
    const ed = await p.evaluate(() => { const t = document.querySelector(".editor-inp"); return t && [parseFloat(t.style.fontSize), t.getBoundingClientRect().width]; });
    ok(ed && ed[0] >= 14 && ed[1] >= 219, "поле редагування на масштабі 30%: шрифт ≥ 14 px, ширина ≥ 220", JSON.stringify(ed));
    await p.keyboard.press("Escape"); await T(`S.view = {x:40, y:40, k:1}; fn.renderNow(); fn.selectOnly([]);`);
    // 9) «+» відпущено над панеллю властивостей: новий блок у видимій частині полотна
    await T(`fn.commit(a[0]); fn.selectOnly(["r"]); S.view = {x:0, y:40, k:1}; fn.renderNow();`, [N("r", "process", "Правий", 860, 300)]);
    const bodyR = await p.evaluate(() => { const r = document.querySelector('#gN [data-part=node][data-id="r"]').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; });
    await p.mouse.move(bodyR[0], bodyR[1]); await p.waitForTimeout(100);
    const qa = await p.evaluate(() => { const g = document.querySelector('[data-part=qa][data-dir="right"]'); if(!g) return null; const r = g.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; });
    const ir = await p.evaluate(() => document.querySelector("#insp").getBoundingClientRect().toJSON());
    if(qa){ await p.mouse.move(qa[0], qa[1]); await p.mouse.down(); await p.mouse.move(ir.x + 100, qa[1], {steps: 8}); await p.mouse.up(); await p.waitForTimeout(200); }
    const nn = await T(`const id = [...S.sel][0], n = S.nodes.get(id), r = document.querySelector("#svg").getBoundingClientRect(); return id && id !== "r" ? [n.x * S.view.k + S.view.x + r.left + n.w * S.view.k, r.right] : null`);
    ok(qa && nn && nn[0] <= nn[1] + 1, "«+» відпущено над панеллю: блок не ховається під нею", JSON.stringify({qa, nn}));
    await p.keyboard.press("Escape"); await T(`fn.selectOnly([])`);
    // 10) мінімальна ширина при зміні розміру — найдовше слово вміщається
    await T(`fn.commit(a[0]); fn.selectOnly(["w"]); S.view = {x:0, y:0, k:1}; fn.renderNow();`, [N("w", "process", "Перевантажувальнийтермінал", 100, 500)]);
    const rs = await p.evaluate(() => { const g = document.querySelector('[data-part=rs][data-id="w"][data-dir="se"]') || document.querySelector('[data-part=rs][data-id="w"]'); const r = g.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; });
    await p.mouse.move(rs[0], rs[1]); await p.mouse.down(); await p.mouse.move(rs[0] - 200, rs[1], {steps: 6}); await p.mouse.up(); await p.waitForTimeout(100);
    const mw = await T(`const n = S.nodes.get("w"); const c = document.createElement("canvas").getContext("2d"); c.font = "500 15px Onest, 'Segoe UI', system-ui, sans-serif"; return [n.w, c.measureText(n.text).width + 28]`);
    ok(mw[0] >= mw[1] - 2, "зміна розміру: блок не вужчий за найдовше слово", JSON.stringify(mw));
    // 11) новий блок у зоні: зона росте
    await T(`fn.commit(a[0]);`, [{k:"n", id:"z", data:{type:"zone", text:"Склад", who:"", x:0, y:900, w:400, h:200, z:-1}}, N("zn", "process", "У зоні", 40, 960)]);
    await T(`fn.quickAdd("zn", "bottom"); fn.finishEdit && fn.finishEdit();`); await p.waitForTimeout(100);
    const zg = await T(`const z = S.nodes.get("z"), id = [...S.sel][0], n = S.nodes.get(id); return {z:[z.x, z.y, z.w, z.h], n:[n.x, n.y, n.w, n.h]}`);
    ok(zg.n[1] + zg.n[3] <= zg.z[1] + zg.z[3] && zg.z[3] > 200, "блок, доданий у зоні: зона виросла й містить його", JSON.stringify(zg));
    await p.keyboard.press("Escape");
    // 11б) новий блок лягає в сусідню доріжку: зона вихідного блока не наповзає на неї
    await T(`fn.commit(a[0]); fn.quickAdd("l1a", "bottom"); fn.finishEdit && fn.finishEdit();`, [{k:"n", id:"l1", data:{type:"zone", text:"Лінія 1", x:3000, y:0, w:800, h:200, z:-1}}, {k:"n", id:"l2", data:{type:"zone", text:"Лінія 2", x:3000, y:200, w:800, h:200, z:-1}}, N("l1a", "process", "A", 3100, 100)]);
    const lz = await T(`const z = S.nodes.get("l1"), n = S.nodes.get([...S.sel][0]); return {z1:z.y + z.h, n:[n.y, n.y + n.h]}`);
    ok(lz.z1 === 200 && lz.n[0] >= 200 && lz.n[1] <= 400, "новий блок у сусідній доріжці: зона вихідного блока не росте", JSON.stringify(lz));
    await p.keyboard.press("Escape");
    // 12) пункт списку: «•» не лишається сам у рядку
    const wr = await T(`return fn.wrapRich("- Перевантажувальнийтермінал далі", 15, 500, 120).map(l => l.map(r => r.t).join(""))`);
    ok(wr[0].length > 3 && wr[0].startsWith("• ") && wr.slice(1).every(l => l.startsWith(" ")), "пункт списку: перше слово в рядку з «•», наступні рядки з відступом", JSON.stringify(wr));
    // 13) порядок кроків презентації: гілка «так» поспіль, стрілки без вістря не враховуються, система не крок 2
    await T(`fn.switchSheet(""); for(const id of [...S.nodes.keys()]) fn.commit([{k:"n", id, data:null}]);`);
    await T(`fn.commit(a[0]); fn.fit(false, null, true);`, [N("wms", "system", "WMS", 0, 0), N("st", "terminal", "Старт", 300, 0), N("d", "decision", "Є?", 300, 150), N("y1", "process", "Так 1", 100, 350), N("y2", "process", "Так 2", 100, 500), N("n1", "process", "Ні 1", 500, 350), N("m", "process", "Злиття", 300, 650), N("end", "terminal", "Кінець", 300, 800),
      E("e1", "st", "d"), E("e2", "d", "n1", "ні"), E("e3", "d", "y1", "так"), E("e4", "y1", "y2"), E("e5", "y2", "m"), E("e6", "n1", "m"), E("e7", "m", "end"), E("e8", "wms", "y2", "", {arrow:"none"}), E("e9", "m", "d")]);
    const ord = await T(`const nums = fn.numberNodes(); return [...nums.entries()].sort((a, b) => a[1] - b[1]).map(x => x[0])`);
    ok(ord.join() === "st,d,y1,y2,n1,m,end,wms", "порядок кроків: так-гілка поспіль, злиття після обох гілок, WMS наприкінці", ord.join());
    const v0 = await T(`return {...S.view}`);
    await p.click("#dPresent"); await p.waitForTimeout(400);
    const pr = await p.evaluate(() => ({top:document.querySelector("#editor .top").getBoundingClientRect().height, dock:document.querySelector("#dock").getBoundingClientRect().height, ban:(() => { const r = document.querySelector("#banner").getBoundingClientRect(); return [r.top, r.height, innerHeight]; })()}));
    ok(pr.top === 0 && pr.dock === 0 && pr.ban[0] > pr.ban[2] / 2, "презентація: без шапки й дока, керування — внизу", JSON.stringify(pr));
    await p.keyboard.press("ArrowRight"); await p.waitForTimeout(350); await p.keyboard.press("Escape"); await p.waitForTimeout(600);
    const v1 = await T(`return {...S.view}`);
    ok(Math.abs(v0.x - v1.x) < .5 && Math.abs(v0.y - v1.y) < .5 && Math.abs(v0.k - v1.k) < .001, "після презентації вигляд як до неї", JSON.stringify([v0, v1]));
    // 14) значки й назви
    await T(`fn.commit([{k:"n", id:"st", data:{...S.nodes.get("st"), locked:true}}]); fn.renderNow();`);
    ok(await p.evaluate(() => /M8 10\.5V7\.5/.test(document.querySelector('#gN [data-part=node][data-id="st"]').innerHTML)), "заблокований блок має значок замка");
    const st = await p.evaluate(() => { const e = document.querySelector("#eStatus"); return [e.textContent, e.dataset.tip]; });
    ok(st[0].length <= 16 && !!st[1], "статус у шапці короткий, повний — у підказці", JSON.stringify(st));
    // 15) на головній тост зникає; картки кошика — з кнопками
    await T(`fn.toast("Довгий тост, який не мав би лишатися на головній")`);
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    ok(await p.evaluate(() => document.querySelector("#toast").hidden), "перехід на головну ховає тост");
    await T(`const [id, pr] = [...S.projects].find(([, x]) => x.name === "Шліфування"); S.projects.set(id, {...pr, deletedAt:Date.now()}); S.homeView = "trash"; fn.renderHome();`);
    await p.click('#hTabs [data-hv="trash"]').catch(() => {}); await p.waitForTimeout(150);
    ok(await p.evaluate(() => !!document.querySelector(".card.trashed [data-restore]") && !!document.querySelector(".card.trashed [data-purge]")), "картка в кошику: «Відновити» і «Видалити назавжди» на картці");
    ok(!errs.length, "без помилок сторінки (комп'ютер)", errs.join("; "));
    await br.close();
  }
  { // ---- Mac: ⌘ у контекстному меню й на панелі дій ----
    const {br, p, T, errs, newProject} = await launch({mac: true});
    await newProject("Mac");
    await T(`fn.commit(a[0]); S.view = {x:40, y:40, k:1}; fn.renderNow(); fn.selectOnly(["a"]);`, [N("a", "process", "Крок", 200, 200)]); await p.waitForTimeout(150);
    const c = await p.evaluate(() => { const r = document.querySelector('#gN [data-part=node][data-id="a"]').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; });
    await p.mouse.click(c[0], c[1], {button: "right"}); await p.waitForTimeout(150);
    const mk = await p.evaluate(() => [[...document.querySelectorAll("#menu .kbd")].map(k => k.textContent), document.querySelector('#ftb [data-f="dup"]')?.dataset.tip]);
    ok(mk[0].includes("⌘D") && !mk[0].some(k => /Ctrl/.test(k)) && /⌘D/.test(mk[1] || ""), "Mac: у меню й на панелі дій — ⌘, а не Ctrl", JSON.stringify(mk));
    ok(!errs.length, "без помилок сторінки (Mac)", errs.join("; "));
    await br.close();
  }
  { // ---- імпорт: зона перетягування, формат і кількість до імпорту ----
    const {br, p, errs, newProject} = await launch();
    await newProject("Імпорт");
    await p.click("#eExport"); await p.click("#menu >> text=Імпорт з draw.io"); await p.waitForSelector("#imDrop");
    await p.fill("#imText", "graph TD\nA-->B\nB-->C"); await p.waitForTimeout(600);
    ok(await p.evaluate(() => /Формат: Mermaid · 3 блоки, 2 зв'язки/.test(document.querySelector("#imInfo").textContent)), "імпорт: формат і кількість блоків видно до «Імпортувати»", await p.evaluate(() => document.querySelector("#imInfo").textContent));
    ok(!errs.length, "без помилок сторінки (імпорт)", errs.join("; "));
    await br.close();
  }
  { // ---- телефон ----
    const {br, p, T, errs, newProject} = await launch({viewport: {width: 390, height: 844}, touch: true, mobile: true, wrapped: true});
    await newProject("Телефон", true);
    await T(`fn.commit(a[0]); S.view = {x:20, y:120, k:1}; fn.renderNow(); fn.selectOnly(["a"]);`, [N("a", "process", "Крок", 20, 40), N("b", "process", "Другий", 20, 240)]);
    await p.waitForTimeout(200);
    const fr = await p.evaluate(() => { const f = document.querySelector("#ftb"); if(f.hidden) return null; const r = f.getBoundingClientRect(); return [r.left, r.right, innerWidth]; });
    ok(fr && fr[0] >= 0 && fr[1] <= fr[2], "телефон: панель дій блока не виходить за край екрана", JSON.stringify(fr));
    await p.tap("#eInsp"); await p.waitForTimeout(300);
    ok(await p.evaluate(() => !document.querySelector("#insp").hidden), "телефон: аркуш властивостей відкрито");
    const dock = await p.evaluate(() => { const d = document.querySelector("#dFilter").getBoundingClientRect(), h = document.elementFromPoint(d.x + d.width/2, d.y + d.height/2); return h && !!h.closest("#dFilter"); });
    ok(dock, "телефон: док не закрито аркушем властивостей");
    await p.tap("#dFilter"); await p.waitForTimeout(150);
    ok(await p.evaluate(() => !document.querySelector("#menu").hidden), "телефон: з відкритим аркушем «Фільтри» відкривають меню");
    await p.keyboard.press("Escape"); await T(`fn.selectOnly([])`); await p.waitForTimeout(150);
    ok(await T(`return !S.inspOpen && document.querySelector("#insp").hidden`), "телефон: зняття виділення закриває аркуш");
    await T(`fn.toast("Цей текст досить довгий, щоб перевірити ширину повідомлення на вузькому екрані телефона")`);
    const tw = await p.evaluate(() => document.querySelector("#toast").getBoundingClientRect().width);
    ok(tw > 300, "телефон: тост майже на всю ширину", "width " + tw);
    await T(`fn.saveVersion("v1")`); await T(`fn.commit([{k:"n", id:"b", data:{...S.nodes.get("b"), text:"Змінено"}}, {k:"n", id:"c", data:{type:"process", text:"Новий", x:20, y:400, w:220, h:84}}])`);
    await T(`return fn.versionData(S.versions.find(v => v.name === "v1")).then(d => fn.startDiff({name:"v1", nodes:d.nodes}))`); await p.waitForTimeout(150);
    const bn = await p.evaluate(() => { const r = document.querySelector("#banner").getBoundingClientRect(); return [r.width, r.height]; });
    ok(bn[0] > 340 && bn[1] < 100, "телефон: банер порівняння майже на всю ширину, не вище двох рядків", JSON.stringify(bn));
    ok(!errs.length, "без помилок сторінки (телефон)", errs.join("; "));
    await br.close();
  }
  try{ fs.unlinkSync(WRAPPED); }catch(e){}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); try{ fs.unlinkSync(WRAPPED); }catch(_){} process.exit(2); });

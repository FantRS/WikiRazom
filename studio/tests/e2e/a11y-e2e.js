// Регресії доступності (B8): гарячі клавіші не перехоплюють кнопки й галочки, палітра з клавіатури, модальні вікна (фокус, пастка, повернення),
// меню (role=menu, стрілки, Esc/Tab), збереження фокуса після дій, назви кнопок, списки панелі, живі області, тема системи, lang,
// примусові кольори, дотикові цілі, картки, вкладки аркушів, комбобокс пошуку, тур. node tests/e2e/a11y-e2e.js
const fs = require("fs"), path = require("path");
const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
const WRAPPED = path.join(require("os").tmpdir(), "studio-a11y-" + process.pid + ".html");
fs.writeFileSync(WRAPPED, '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + fs.readFileSync(PATHS.artifact, "utf8") + "</body></html>");
let fail = 0;
const ok = (c, name, info) => { console.log((c ? "✓ " : "✗ ") + name + (!c && info ? "  — " + info : "")); if(!c) fail++; };
// мінімальне сховище claude.ai: window.__off = true — записи відповідають «unavailable» (немає зв'язку)
const MOCK = `(() => { const data = {}, subs = new Map(); const err = (code) => Object.assign(new Error(code), {code});
  const snap = c => { const docs = Object.entries(data[c] || {}).map(([id, d]) => ({id, exists:true, data:() => d})); return {docs, size:docs.length, empty:!docs.length}; };
  const notify = c => setTimeout(() => (subs.get(c) || []).forEach(f => f(snap(c))), 5);
  const w = f => new Promise((res, rej) => setTimeout(() => { if(window.__off) return rej(err("unavailable")); try{ res(f()); }catch(e){ rej(e); } }, 5));
  const db = {collection(c){ return {doc(id){ return {set:d => w(() => { (data[c] = data[c] || {})[id] = JSON.parse(JSON.stringify(d)); notify(c); }), update:d => w(() => { if(!data[c] || !data[c][id]) throw err("invalid_argument"); data[c][id] = {...data[c][id], ...JSON.parse(JSON.stringify(d))}; notify(c); }), delete:() => w(() => { if(data[c]) delete data[c][id]; notify(c); }), get:() => w(() => ({id, exists:!!(data[c] && data[c][id]), data:() => data[c] && data[c][id]}))}; },
    get:() => w(() => snap(c)), onSnapshot(fn){ if(!subs.has(c)) subs.set(c, new Set()); subs.get(c).add(fn); setTimeout(() => fn(snap(c)), 5); return () => subs.get(c).delete(fn); }}; }};
  const user = {id:async () => "u1", name:async () => "Тестер", me:async () => ({id:"u1", name:"Тестер"}), can:async () => true, profiles:async ids => Object.fromEntries([].concat(ids).map(i => [i, {id:i, name:"Тестер"}]))};
  window.claude = {use:async n => n === "db" ? db : n === "user" ? user : null}; })();`;
async function launch(opts = {}){
  const br = await chromium.launch();
  const ctx = await br.newContext({viewport: opts.viewport || {width: 1360, height: 860}, hasTouch: !!opts.touch, isMobile: !!opts.mobile, colorScheme: opts.colorScheme || "light"});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  await ctx.addInitScript(() => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} });
  if(opts.init) await ctx.addInitScript(opts.init);
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", e => errs.push("PE " + e.message));
  await p.goto("file://" + (opts.wrapped ? WRAPPED : PATHS.artifact));
  await p.waitForSelector("#home:not([hidden])");
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  const newProject = async (name, tpl) => { await p.click("#hNew"); await p.fill("#npName", name); if(tpl) await p.click(`[data-tpl="${tpl}"]`); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(600); await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove())); };
  const act = () => p.evaluate(() => { const a = document.activeElement; return !a || a === document.body ? "BODY" : a.tagName.toLowerCase() + (a.id ? "#" + a.id : "") + (a.dataset.f ? "[f=" + a.dataset.f + "]" : "") + (a.classList.contains("mi") ? ".mi" : ""); });
  return {br, ctx, p, T, errs, newProject, act};
}
(async () => {
  { // ---- редактор, клавіатура ----
    const {br, p, T, errs, newProject, act} = await launch();
    // модальне вікно «Новий проєкт»: фокус у полі, Tab не виходить, решта сторінки inert, Esc — назад на «Новий проєкт»
    await p.focus("#hNew"); await p.keyboard.press("Enter"); await p.waitForTimeout(200);
    const dl = await p.evaluate(() => { const d = document.querySelector("#modal .dlg"), h = d && document.getElementById(d.getAttribute("aria-labelledby")); return {modal:d && d.getAttribute("aria-modal"), title:h && h.textContent, inert:document.querySelector("#app").inert}; });
    ok(dl.modal === "true" && dl.title === "Новий проєкт" && dl.inert, "діалог: aria-modal, aria-labelledby на заголовок, сторінка позаду inert", JSON.stringify(dl));
    ok(await act() === "input#npName", "діалог: фокус у полі назви", await act());
    let out = 0; for(let i = 0; i < 20; i++){ await p.keyboard.press(i % 3 ? "Tab" : "Shift+Tab"); if(!(await p.evaluate(() => document.querySelector("#modal").contains(document.activeElement)))) out++; }
    ok(!out, "діалог: Tab / Shift+Tab не виходять за його межі", out + " виходів");
    await p.keyboard.press("Escape"); await p.waitForTimeout(100);
    ok(await act() === "button#hNew" && !(await p.evaluate(() => document.querySelector("#app").inert)), "діалог: Esc повертає фокус на «Новий проєкт», inert знято", await act());
    await newProject("Доступність", "process");
    const ids = await T(`return [...S.nodes.keys()]`);
    // 1) галочка, посилання, кнопка у фокусі
    await T(`fn.selectOnly([])`); await p.waitForTimeout(100);
    await p.focus("#iNum"); const c0 = await p.isChecked("#iNum"); await p.keyboard.press("Space"); await p.waitForTimeout(150);
    ok(await p.isChecked("#iNum") !== c0, "пробіл на галочці «Нумерація» перемикає її");
    await T(`const n = S.nodes.get(a[0]); fn.commit([{k:"n", id:a[0], data:{...n, text:"Див. [інструкцію](https://example.com/doc)"}}]); fn.selectOnly([a[0]])`, ids[1]); await p.waitForTimeout(200);
    await p.evaluate(() => { const a = document.querySelector("#insp a"); a.addEventListener("click", e => e.preventDefault()); a.focus(); }); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    ok(!(await T(`return !!S.editing`)), "Enter на посиланні в панелі не починає редагування блока");
    await T(`fn.selectOnly([a[0]])`, ids[2]); await p.waitForTimeout(150);
    const n0 = await T(`return S.nodes.size`); await p.focus("#iClose"); await p.keyboard.press("Delete"); await p.waitForTimeout(150);
    ok(await T(`return S.nodes.size`) === n0, "Delete з фокусом на кнопці панелі не видаляє блок");
    await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press("Delete"); await p.waitForTimeout(200);
    ok(await T(`return S.nodes.size`) === n0 - 1, "Delete на тілі сторінки видаляє виділений блок");
    ok(await act() === "svg#svg", "після видалення з клавіатури фокус — на полотні", await act());
    await T(`fn.undo()`); await T(`fn.selectOnly([a[0]])`, ids[2]); await p.waitForTimeout(150);
    await p.keyboard.press("Delete"); await p.waitForTimeout(150);
    ok(await T(`return S.nodes.size`) === n0 - 1, "Delete з фокусом на полотні видаляє блок (гарячі клавіші на полотні працюють)");
    await T(`fn.undo()`); await T(`fn.selectOnly([a[0]])`, ids[2]); await p.waitForTimeout(250);
    await p.click('#ftb [data-f="dup"]'); await p.waitForTimeout(150); const n1 = await T(`return S.nodes.size`);
    await p.keyboard.press("Delete"); await p.waitForTimeout(150);
    ok(await T(`return S.nodes.size`) === n1 - 1, "після клацання мишею по кнопці панелі дій Delete і далі видаляє виділене");
    await T(`fn.undo(); fn.undo()`);
    // рев'ю B8: клацання мишею по зразку / іконці (панель перебудовується, фокус відновлюється на новій кнопці) і по підпису галочки — Delete і далі видаляє
    for(const sel of ['#insp [data-color="blue"]', '#insp [data-icon="i_truck"]']){
      await T(`fn.selectOnly([a[0]])`, ids[1]); await p.waitForTimeout(200); await p.click(sel); await p.waitForTimeout(200); const m0 = await T(`return S.nodes.size`);
      await p.keyboard.press("Delete"); await p.waitForTimeout(150);
      ok(await T(`return S.nodes.size`) === m0 - 1, "клік мишею по " + sel + " у панелі, потім Delete — блок видалено", await act()); await T(`fn.undo(); fn.undo()`);
    }
    await T(`fn.selectOnly([])`); await p.waitForTimeout(200); await p.click("label:has(#iSnap)", {position:{x:120, y:8}}); await p.waitForTimeout(150);
    { await T(`S.sel.clear(); S.sel.add(a[0])`, ids[1]); const m0 = await T(`return S.nodes.size`); await p.keyboard.press("Delete"); await p.waitForTimeout(150);
      ok(await T(`return S.nodes.size`) === m0 - 1 && await act() !== "BODY", "клік мишею по підпису галочки, потім Delete — блок видалено", await act()); await T(`fn.undo()`); await p.click("label:has(#iSnap)", {position:{x:120, y:8}}); }
    // 2) палітра з клавіатури
    let nn = await T(`return S.nodes.size`);
    await p.focus('#pal [data-shape="decision"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
    ok(await T(`return S.nodes.size`) === nn + 1 && await act() === "textarea", "палітра: Enter додає одну фігуру й відкриває редагування тексту", await act());
    await p.keyboard.press("Escape"); await p.waitForTimeout(200);
    ok(await act() === "svg#svg", "Esc з редагування — фокус на полотні", await act());
    nn = await T(`return S.nodes.size`); await p.click('#pal [data-shape="process"]'); await p.waitForTimeout(300); await p.keyboard.press("Escape");
    ok(await T(`return S.nodes.size`) === nn + 1, "палітра: клік мишею додає рівно одну фігуру");
    // 3) меню: role=menu, стрілки, Esc і Tab
    await p.focus("#eExport"); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    const m = await p.evaluate(() => { const m = document.querySelector("#menu"); return {role:m.getAttribute("role"), item:m.querySelector(".mi").getAttribute("role"), exp:document.querySelector("#eExport").getAttribute("aria-expanded"), pop:document.querySelector("#eExport").getAttribute("aria-haspopup"), first:document.activeElement === m.querySelector(".mi")}; });
    ok(m.role === "menu" && m.item === "menuitem" && m.exp === "true" && m.pop === "menu" && m.first, "меню: role=menu/menuitem, aria-expanded, фокус на першому пункті", JSON.stringify(m));
    await p.keyboard.press("ArrowDown"); await p.waitForTimeout(50);
    ok(await p.evaluate(() => document.activeElement === document.querySelectorAll("#menu .mi")[1]), "меню: ↓ — наступний пункт");
    await p.keyboard.press("End"); ok(await p.evaluate(() => { const a = document.querySelectorAll("#menu .mi"); return document.activeElement === a[a.length - 1]; }), "меню: End — останній пункт");
    await p.keyboard.press("Escape"); await p.waitForTimeout(80);
    ok(await act() === "button#eExport" && await p.evaluate(() => document.querySelector("#menu").hidden && document.querySelector("#eExport").getAttribute("aria-expanded") === "false"), "меню: Esc закриває й повертає фокус на кнопку", await act());
    await p.keyboard.press("Enter"); await p.waitForTimeout(100); await p.keyboard.press("Tab"); await p.waitForTimeout(80);
    ok(await p.evaluate(() => document.querySelector("#menu").hidden), "меню: Tab закриває меню");
    await T(`fn.selectOnly([a[0]])`, ids[1]); await p.evaluate(() => document.activeElement.blur()); const y0 = await T(`return S.nodes.get(a[0]).y`, ids[1]);
    await p.keyboard.press("ArrowDown"); await p.waitForTimeout(80);
    ok(await T(`return S.nodes.get(a[0]).y`, ids[1]) !== y0, "після закриття меню гарячі клавіші знову діють");
    // меню з вибраним станом — menuitemradio
    await T(`fn.selectOnly([a[0]])`, ids[1]); await p.waitForTimeout(250);
    await p.focus('#ftb [data-f="color"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    ok(await p.evaluate(() => { const on = document.querySelector("#menu .mi.on"); return on && on.getAttribute("role") === "menuitemradio" && on.getAttribute("aria-checked") === "true" && document.activeElement === on; }), "меню кольору: menuitemradio, фокус на вибраному");
    await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await act() === "button[f=color]" && await T(`return S.nodes.get(a[0]).color`, ids[1]) === "blue", "вибір кольору з клавіатури: фокус лишається на кнопці «Колір»", await act());
    // 4) фокус після перебудови панелі
    await p.focus('#insp .sw[data-color="green"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await p.evaluate(() => { const a = document.activeElement; return a && a.dataset.color === "green" && a.getAttribute("aria-checked") === "true" && a.getAttribute("role") === "radio"; }), "зразок кольору (radio): після вибору фокус на ньому ж");
    await p.keyboard.press("ArrowRight"); await p.waitForTimeout(80);
    ok(await p.evaluate(() => document.activeElement.dataset.color === "amber") && await T(`return S.nodes.get(a[0]).color`, ids[1]) === "green", "зразки: → переводить фокус, але не змінює колір");
    await p.focus('#insp .shp[data-type="decision"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await p.evaluate(() => document.activeElement.dataset.type === "decision"), "зміна фігури в панелі: фокус на кнопці фігури");
    // 5) список статусу: стрілки — без запису, запис один раз при виході; «Нова роль» — кнопка
    await T(`fn.selectOnly([a[0]])`, ids[2]); await p.waitForTimeout(200);
    const u0 = await T(`return S.undo.length`);
    await p.focus("#iStatus"); for(let i = 0; i < 3; i++){ await p.keyboard.press("ArrowDown"); await p.waitForTimeout(60); }
    ok(await T(`return S.undo.length`) === u0, "статус: стрілки по закритому списку не пишуть зміни");
    await p.focus("#iDet"); await p.waitForTimeout(150);
    ok(await T(`return S.undo.length`) === u0 + 1 && await T(`return S.nodes.get(a[0]).status`, ids[2]) === "done", "статус: один запис при виході зі списку", await T(`return [S.undo.length, S.nodes.get(a[0]).status]`, ids[2]));
    ok(await act() === "textarea#iDet", "після запису фокус лишився там, куди перейшли", await act());
    await p.focus("#iWho"); await p.keyboard.press("ArrowDown"); await p.waitForTimeout(150);
    ok(await p.evaluate(() => document.querySelector("#modal").hidden && !document.querySelector('#iWho option[value="__new"]') && !!document.querySelector("#iNewRole")), "роль: ↓ не відкриває діалог; «Нова роль» — окрема кнопка");
    await p.keyboard.press("Enter"); await p.waitForTimeout(100);
    // рев'ю B8: стрілки в «Статусі» при кількох виділених, потім клік мишею по іншому блоку — зміна йде тим блокам, з якими почали, а не новому виділенню
    { const ns = await T(`return [...S.nodes.keys()].filter(id => S.nodes.get(id).type !== "zone" && !S.nodes.get(id).status)`);
      await T(`fn.selectOnly([a[0], a[1]])`, ns[0], ns[1]); await p.waitForTimeout(250);
      await p.focus("#iStatus"); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); await p.waitForTimeout(80);
      await T(`fn.fit(true)`); await p.waitForTimeout(300);
      const pt = await T(`const n = S.nodes.get(a[0]), r = document.getElementById("svg").getBoundingClientRect(); return {x:r.left + (n.x + n.w/2)*S.view.k + S.view.x, y:r.top + (n.y + n.h/2)*S.view.k + S.view.y}`, ns[2]);
      await p.mouse.click(pt.x, pt.y); await p.waitForTimeout(300);
      const st = await T(`return a.map(id => S.nodes.get(id).status || "")`, ns[0], ns[1], ns[2]);
      ok(st[0] && st[0] === st[1] && !st[2], "статус кількох блоків: відкладений запис — тим блокам, з якими почали", JSON.stringify(st)); }
    // рев'ю B8: Tab зі зміненого поля «Опис» — запис перебудовує панель, фокус переходить на наступне поле, а не на body
    await T(`fn.selectOnly([a[0]])`, ids[1]); await p.waitForTimeout(250);
    await p.focus("#iDet"); await p.keyboard.type(" деталі"); await p.keyboard.press("Tab"); await p.waitForTimeout(200);
    ok(await act() === "textarea#cIn" && /деталі$/.test(await T(`return S.nodes.get(a[0]).details || ""`, ids[1])), "Tab зі зміненого «Опису» — фокус на полі коментаря", await act());
    // 6) назви кнопок
    const unnamed = await p.evaluate(() => [...document.querySelectorAll("button,[role=button]")].filter(b => b.getClientRects().length && !(b.getAttribute("aria-label") || b.getAttribute("aria-labelledby") || b.textContent.trim())).map(b => b.outerHTML.slice(0, 80)));
    ok(!unnamed.length, "у редакторі немає кнопок без назви", unnamed.join(" | "));
    ok(await p.evaluate(() => document.querySelector("#dUndo").getAttribute("aria-keyshortcuts") === "Control+Z" && /^Масштаб \d+%$/.test(document.querySelector("#zoomv").getAttribute("aria-label"))), "aria-keyshortcuts із підказки, масштаб у назві #zoomv");
    // 7) живі області: тост → #sr, видалення оголошується один раз
    await p.evaluate(() => { window.__ann = []; new MutationObserver(() => { const t = document.querySelector("#sr").textContent; if(t) window.__ann.push(t); }).observe(document.querySelector("#sr"), {childList:true, characterData:true, subtree:true}); });
    await T(`fn.selectOnly([a[0]])`, ids[3]); await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press("Delete"); await p.waitForTimeout(300);
    const ann = await p.evaluate(() => window.__ann);
    ok(ann.length === 1 && /видалено/.test(ann[0]), "видалення оголошується в #sr рівно один раз", JSON.stringify(ann));
    ok(await p.evaluate(() => !document.querySelector("#toast").hasAttribute("role")), "тост без власної ролі (оголошення — лише через #sr)");
    await T(`fn.undo()`);
    // 8) пошук — комбобокс
    await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press("Control+f"); await p.waitForTimeout(150);
    const cb = await p.evaluate(() => { const i = document.activeElement, l = document.getElementById(i.getAttribute("aria-controls")); return {role:i.getAttribute("role"), lb:l && l.getAttribute("role"), opt:l && l.querySelector("[role=option]") && true, ad:i.getAttribute("aria-activedescendant")}; });
    ok(cb.role === "combobox" && cb.lb === "listbox" && cb.opt && cb.ad === "sr-0", "пошук: combobox → listbox з option, aria-activedescendant", JSON.stringify(cb));
    await p.keyboard.press("ArrowDown"); const ad = await p.evaluate(() => document.activeElement.getAttribute("aria-activedescendant"));
    const want = await p.evaluate(() => document.querySelector("#sr-1").dataset.hit);
    await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(ad === "sr-1" && await T(`return [...S.sel][0]`) === want && await act() === "svg#svg", "пошук: ↓ і Enter вибирають другий результат, фокус — на полотні", ad + " " + (await act()));
    // 9) вкладки аркушів
    await T(`fn.saveSheets([{id:"s9", name:"Другий"}])`); await p.waitForTimeout(150);
    const sh = await p.evaluate(() => ({tl:!!document.querySelector('#sheets [role=tablist] [role=tab]'), addOut:!document.querySelector("#shAdd").closest("[role=tablist]"), tab:[...document.querySelectorAll("#sheets [role=tab]")].map(t => t.tabIndex).join(",")}));
    ok(sh.tl && sh.addOut && sh.tab === "0,-1", "аркуші: tablist, «+» поза ним, блукаючий tabindex", JSON.stringify(sh));
    await p.focus('#sheets [role=tab][aria-selected="true"]'); await p.keyboard.press("ArrowRight");
    ok(await p.evaluate(() => document.activeElement.dataset.sh === "s9"), "аркуші: → переходить на наступну вкладку");
    await p.keyboard.press("F2"); await p.waitForTimeout(150);
    ok(await p.evaluate(() => !document.querySelector("#modal").hidden && document.querySelector("#tdIn").value === "Другий"), "аркуші: F2 — перейменування");
    await p.keyboard.press("Escape");
    // 10) презентація: Enter на «Далі» двічі — два кроки
    await p.focus("#dPresent"); await p.keyboard.press("Enter"); await p.waitForTimeout(300);
    ok(await act() === "button#prN", "презентація: фокус на «Далі»", await act());
    const step = () => T(`return S.present && S.present.i`);
    await p.keyboard.press("Enter"); await p.waitForTimeout(150); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    ok(await step() === 2, "презентація: Enter на «Далі» двічі — два кроки", String(await step()));
    ok(await p.evaluate(() => document.querySelector("#banner .bn-t").getAttribute("role") === "status" && !document.querySelector("#banner").getAttribute("role")), "банер: role=status лише на тексті");
    await p.keyboard.press("Escape"); await p.waitForTimeout(150);
    ok(!(await T(`return !!S.present`)) && await act() === "button#dPresent", "кінець презентації — фокус на кнопці «Презентація»", await act());
    // 11) структура
    ok(await p.evaluate(() => document.documentElement.lang === "uk" && document.querySelector("#app").lang === "uk" && document.querySelector("main.ed-body") && document.querySelector("#mini").getAttribute("role") === "img"), "lang=uk, редактор — <main>, мінікарта — img");
    await T(`fn.selectOnly([a[0]])`, ids[1]); await p.waitForTimeout(200);
    ok(await p.evaluate(() => document.querySelectorAll("#insp h3.lbl").length > 3 && !!document.querySelector('#insp [role=radiogroup][aria-labelledby="ihColor"]')), "панель: заголовки розділів h3, кольори — radiogroup");
    ok(await p.evaluate(() => window.__studio.fn.renderNow() || true) && await T(`const n = S.nodes.get(a[0]); fn.commit([{k:"n", id:a[0], data:{...n, status:"done"}}]); fn.renderNow(); return [...document.querySelectorAll("#gN text")].some(t => t.textContent === "✔✔")`, ids[1]), "статус «Зроблено» — подвійна галочка, не лише колір");
    // тур — діалог із фокусом на «Далі», після завершення фокус повертається
    await p.focus("#eHelp"); await T(`localStorage.removeItem("studio-tour-done"); fn.selectOnly([])`); await p.evaluate(() => document.querySelector("#eHelp").focus());
    await p.evaluate(() => window.__studio.fn.openHelp()); await p.waitForTimeout(100); await p.click("#tourAgain"); await p.waitForTimeout(200);
    ok(await p.evaluate(() => { const t = document.querySelector(".tour"); return t && t.getAttribute("role") === "dialog" && document.getElementById(t.getAttribute("aria-labelledby")) && document.activeElement === t.querySelector(".tn"); }), "тур: role=dialog з назвою, фокус на «Далі»");
    await p.keyboard.press("Escape"); await p.waitForTimeout(100);
    ok(await p.evaluate(() => !document.querySelector(".tour") && document.activeElement !== document.body), "тур: Esc закриває, фокус не губиться", await act());
    ok(!errs.length, "без помилок сторінки (редактор)", errs.join("; "));
    await br.close();
  }
  { // ---- сторінка проєктів: картки ----
    const {br, p, T, errs, newProject, act} = await launch();
    await newProject("Перший"); await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
    await newProject("Другий"); await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.waitForTimeout(200);
    const card = await p.evaluate(() => { const c = document.querySelector(".card[data-open]"); return {tag:c.tagName, h:!!c.querySelector("h3 > button.card-open"), desc:!!document.getElementById(c.querySelector(".card-open").getAttribute("aria-describedby")), star:c.querySelector("[data-fav]").getAttribute("aria-pressed")}; });
    ok(card.tag === "ARTICLE" && card.h && card.desc && card.star === "false", "картка: <article>, назва — кнопка в h3 з описом, зірочка з aria-pressed", JSON.stringify(card));
    await p.focus(".card [data-fav]"); await p.keyboard.press("Enter"); await p.waitForTimeout(200);
    ok(await p.evaluate(() => { const a = document.activeElement; return a.matches("[data-fav]") && a.getAttribute("aria-pressed") === "true" && a.getAttribute("aria-label") === "Прибрати з вибраного"; }), "зірочка: після перемикання фокус лишається на ній, стан і назва оновлені");
    await p.focus(".card .card-open"); await p.keyboard.press("Space"); await p.waitForSelector("#editor:not([hidden])", {timeout: 3000}).catch(() => {});
    ok(await p.evaluate(() => !document.querySelector("#editor").hidden), "картка: пробіл відкриває проєкт");
    await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])"); await p.waitForTimeout(200);
    // рев'ю B8: картку перебудовано (віддалена зміна) — фокус лишається на її назві
    { const cid = await p.evaluate(() => document.querySelector(".card[data-open]").dataset.open); await p.focus(`.card[data-open="${cid}"] .card-open`);
      await T(`const pr = S.projects.get(a[0]); S.projects.set(a[0], {...pr, name:"Перейменований", updatedAt:Date.now() - 5000}); fn.renderHome()`, cid); await p.waitForTimeout(200);
      ok(await p.evaluate(() => document.activeElement.matches(".card-open") && document.activeElement.textContent === "Перейменований"), "картка: після перебудови фокус лишається на назві", await act()); }
    const pid = await p.evaluate(() => document.querySelector(".card[data-open]").dataset.open);
    await T(`fn.renderHome()`); await p.focus(`[data-more="${pid}"]`); await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    await p.keyboard.press("End"); await p.keyboard.press("Enter"); await p.waitForTimeout(200);
    ok(await act() === "button" && await p.evaluate(() => document.activeElement.matches("#modal [data-close].btn")), "видалення проєкту: фокус на «Скасувати»", await act());
    await p.click("#dlGo"); await p.waitForTimeout(200); await p.click('[data-hv="trash"]'); await p.waitForTimeout(200);
    await p.focus(".card.trashed .card-open"); await p.keyboard.press("Enter"); await p.waitForTimeout(250);
    ok(await p.evaluate(() => !document.querySelector("#menu").hidden && document.querySelector("#editor").hidden && [...document.querySelectorAll("#menu .mi")].some(b => /Відновити/.test(b.textContent))), "картка в кошику: Enter відкриває меню відновлення, а не редактор");
    ok(!errs.length, "без помилок сторінки (картки)", errs.join("; "));
    await br.close();
  }
  { // ---- тема системи, примусові кольори ----
    const {br, p, T, errs, newProject} = await launch({colorScheme: "dark", init: () => { try{ localStorage.setItem("studio-theme", "light"); }catch(e){} }});
    ok(await p.evaluate(() => document.documentElement.getAttribute("data-app-theme")) === "dark", "темна тема системи й старе автоматичне «light» без вибору — відкривається темною");
    await p.click("#hTheme"); await p.waitForTimeout(100);
    ok(await p.evaluate(() => document.documentElement.getAttribute("data-app-theme") === "light" && localStorage.getItem("studio-theme-set") === "1"), "явний вибір теми запам'ятовується");
    await p.emulateMedia({colorScheme: "light"}); await p.emulateMedia({colorScheme: "dark"}); await p.waitForTimeout(100);
    ok(await p.evaluate(() => document.documentElement.getAttribute("data-app-theme")) === "light", "після явного вибору зміна теми системи не перемикає студію");
    await newProject("Кольори", "process"); await T(`fn.selectOnly([[...S.nodes.keys()][0]])`); await p.waitForTimeout(200);
    await p.emulateMedia({forcedColors: "active"}); await p.waitForTimeout(150);
    const fc = await p.evaluate(() => { const s = document.querySelector('#insp .sw[aria-checked="true"]'); const cs = getComputedStyle(s); return {adj:cs.forcedColorAdjust, ol:cs.outlineStyle}; });
    ok(fc.adj === "none" && fc.ol === "solid", "примусові кольори: зразки зберігають колір, вибраний — з рамкою", JSON.stringify(fc));
    ok(!errs.length, "без помилок сторінки (тема)", errs.join("; "));
    await br.close();
  }
  { // ---- телефон: дотикові цілі й шрифт полів ----
    const {br, p, T, errs, newProject} = await launch({viewport: {width: 390, height: 844}, touch: true, mobile: true, wrapped: true});
    await newProject("Телефон", "process"); await T(`fn.selectOnly([[...S.nodes.keys()][0]])`); await p.waitForTimeout(300);
    const small = await p.evaluate(() => [...document.querySelectorAll("#dock .ib, #ftb .ib, #ftb .fb, #pal button, #editor .top .ib")].filter(b => { const r = b.getBoundingClientRect(); return r.width && (r.width < 44 || r.height < 44); }).map(b => (b.id || b.dataset.f || b.dataset.shape) + ":" + Math.round(b.getBoundingClientRect().width) + "x" + Math.round(b.getBoundingClientRect().height)));
    ok(!small.length, "телефон: кнопки доку, панелі дій, фігур і шапки — щонайменше 44 px", small.join(" "));
    ok(await p.evaluate(() => /Погодж|Статус|Обговор|Зроблено|Відкинуто|Різні/.test(getComputedStyle(document.querySelector('#ftb [data-f="status"] .t-s')).display !== "none" ? document.querySelector('#ftb [data-f="status"] .t-s').textContent : "")), "телефон: статус у панелі дій — коротким словом, не лише крапкою");
    await p.evaluate(() => document.querySelector("#eInsp").click()); await p.waitForTimeout(250);
    const fs_ = await p.evaluate(() => [...new Set([...document.querySelectorAll("input,textarea,select")].filter(e => e.getClientRects().length).map(e => parseFloat(getComputedStyle(e).fontSize)))]);
    ok(fs_.length && fs_.every(x => x >= 16), "телефон: поля вводу 16 px (iOS не збільшує сторінку)", fs_.join(","));
    ok(!errs.length, "без помилок сторінки (телефон)", errs.join("; "));
    await br.close();
  }
  { // ---- офлайн: одне оголошення ----
    const {br, p, T, errs, newProject} = await launch({init: MOCK});
    await newProject("Офлайн", "process"); await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 8000}).catch(() => {});
    await p.evaluate(() => { window.__ann = []; new MutationObserver(() => { const t = document.querySelector("#sr").textContent; if(t) window.__ann.push(t); }).observe(document.querySelector("#sr"), {childList:true, characterData:true, subtree:true}); window.__off = true; });
    for(let i = 0; i < 3; i++){ await T(`const id = [...S.nodes.keys()][0], n = S.nodes.get(id); fn.commit([{k:"n", id, data:{...n, text:"Офлайн " + a[0]}}])`, i); await p.waitForTimeout(400); }
    await p.waitForTimeout(800);
    const ann = await p.evaluate(() => window.__ann.filter(t => /Офлайн/.test(t)));
    ok(ann.length === 1, "зв'язок зник: рівно одне оголошення «Офлайн»", JSON.stringify(await p.evaluate(() => window.__ann)));
    ok(await p.evaluate(() => document.querySelector("#eMore").dataset.st === "warn"), "стан збереження на телефоні — позначка на «⋯»");
    await p.evaluate(() => { window.__off = false; window.__ann = []; });
    await p.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000}).catch(() => {}); await p.waitForTimeout(300);
    ok(await p.evaluate(() => window.__ann.some(t => /Збережено/.test(t))), "зв'язок відновився: оголошено «Збережено»", JSON.stringify(await p.evaluate(() => window.__ann)));
    ok(!errs.length, "без помилок сторінки (офлайн)", errs.join("; "));
    await br.close();
  }
  try{ fs.unlinkSync(WRAPPED); }catch(e){}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); try{ fs.unlinkSync(WRAPPED); }catch(_){} process.exit(2); });

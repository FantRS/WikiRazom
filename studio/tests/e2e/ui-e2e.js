// Регресії інтерфейсу (знайдені пошуком багів): подвійний/правий клік, виділення після дублювання, банери режимів,
// презентація, фільтр, імпорт і Ctrl+Z, невідомий статус, видалений проєкт, тур, шапка на телефоні. node tests/e2e/ui-e2e.js
// Shared harness for UI bug hunting
const fs = require("fs"), path = require("path");
const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
const OUT = require("os").tmpdir();
// сторінка з мета-тегом viewport, як її віддає claude.ai (для перевірок на телефоні)
const WRAPPED = path.join(OUT, "studio-wrapped-" + process.pid + ".html");
fs.writeFileSync(WRAPPED, '<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + fs.readFileSync(PATHS.artifact, "utf8") + "</body></html>");
async function launch(opts = {}){
  const br = await chromium.launch();
  const ctx = await br.newContext({viewport: opts.viewport || {width: 1360, height: 860}, hasTouch: !!opts.touch, isMobile: !!opts.mobile, deviceScaleFactor: opts.dpr || 1});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  if(opts.init) await ctx.addInitScript(opts.init);
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", e => errs.push("PE " + e.message + " @ " + (e.stack || "").split("\n").slice(1, 3).join(" | ")));
  p.on("console", m => m.type() === "error" && !/ERR_FAILED|net::/.test(m.text()) && errs.push("CE " + m.text()));
  await p.goto("file://" + (opts.wrapped ? WRAPPED : PATHS.artifact));
  await p.waitForSelector("#home:not([hidden])");
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  const shot = async name => { await p.screenshot({path: path.join(OUT, name + ".png")}); return name; };
  const noTour = () => p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
  async function newProject(name = "Тест", tpl){
    await p.click("#hNew"); await p.fill("#npName", name);
    if(tpl) await p.click(`[data-tpl="${tpl}"]`);
    await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(900); await noTour();
  }
  // generic state check
  const state = () => p.evaluate(() => {
    const S = window.__studio.S, pal = document.querySelector("#pal"), cs = getComputedStyle(pal), r = pal.getBoundingClientRect();
    return {body: document.body.className, palHidden: pal.hidden, palDisp: cs.display, palRect: [r.x, r.y, r.width, r.height].map(Math.round),
      ro: S.ro, present: !!S.present, presentId: S.presentId || null, focus: S.focusSet ? S.focusSet.size : null, filter: S.filter || null, diff: !!S.diff, preview: !!S.preview,
      editing: !!S.editing, banner: (() => { const b = document.querySelector("#banner"); return b && !b.hidden ? b.textContent.trim().slice(0, 100) : null; })(),
      modal: !document.querySelector("#modal").hidden, menu: !document.querySelector("#menu").hidden, ftb: !document.querySelector("#ftb").hidden,
      tour: document.querySelectorAll(".tour,.tour-ring").length, insp: !document.querySelector("#insp").hidden, inspOpen: S.inspOpen, mini: !document.querySelector("#mini").hidden,
      sheet: S.sheet, nodes: S.nodes.size, edges: S.edges.size, undo: S.undo.length, tool: S.tool, space: S.space, sel: [...S.sel], selEdge: S.selEdge, hash: location.hash,
      editorHidden: document.querySelector("#editor").hidden, homeHidden: document.querySelector("#home").hidden, toast: (() => { const t = document.querySelector("#toast"); return t.hidden ? null : t.textContent; })()};
  });
  return {br, ctx, p, errs, T, shot, newProject, state, noTour};
}


// Consolidated repro: each line prints BUG (still reproduces) or ok. node repro-all.js

const noTour = () => { try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){} };
let fail = 0;
const R = (name, bug, info) => { console.log((bug ? "✗ " : "✓ ") + name + (bug && info ? "  — " + info : "")); if(bug) fail++; };
const ctr = (p, id) => p.evaluate(id => { const g = document.querySelector(`#gN [data-part=node][data-id="${id}"]`); const r = g.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; }, id);
(async () => {
  { // desktop scenarios
    const H = await launch({init: noTour}); const {p, T, state} = H;
    await H.newProject("Repro", "decision");
    const ids = await T(`return [...S.nodes.keys()]`);
    // 1 double-click edit existing block
    let c = await ctr(p, ids[1]); await p.mouse.dblclick(c[0], c[1]); await p.waitForTimeout(250);
    R("dblclick existing block opens inline editor", !(await state()).editing); await p.keyboard.press("Escape");
    // 2 right-click node shows node menu
    await p.mouse.click(c[0], c[1], {button: "right"}); await p.waitForTimeout(150);
    const first = await p.locator("#menu .mi").first().textContent(); R("right-click block shows block menu", !/Редагувати/.test(first), "first item: " + first); await p.keyboard.press("Escape");
    // 3 selection after duplicating 6 blocks
    await p.mouse.click(700, 120); await p.keyboard.press("Control+a"); await p.keyboard.press("Control+d"); await p.waitForTimeout(400);
    let s = await state(); R("Ctrl+D of 6 blocks keeps 6 selected", s.sel.length !== 6, "selected " + s.sel.length); await T(`fn.undo()`); await p.keyboard.press("Escape");
    // 4 compare -> present -> exit leaves diff
    await p.click("#eVersions"); await p.fill("#vName", "v1"); await p.click("#vSave"); await p.waitForTimeout(100); await p.keyboard.press("Escape");
    await T(`fn.commit([{k:"n", id:a[0], data:{...S.nodes.get(a[0]), text:"Змінено"}}])`, ids[1]);
    await p.click("#eVersions"); await p.click("[data-vcmp]"); await p.waitForTimeout(200);
    await p.click("#dPresent"); await p.waitForTimeout(200); await p.keyboard.press("Escape"); await p.waitForTimeout(200);
    s = await state(); R("compare survives presentation without a way to close", s.diff && !s.banner, `diff=${s.diff} banner=${s.banner}`);
    await p.keyboard.press("Escape"); s = await state(); R("Esc closes compare", s.diff);
    await T(`S.diff = null; fn.renderNow()`);
    // 5 banner covers sheet tabs
    await p.click("#eVersions"); await p.click("[data-vcmp]"); await p.waitForTimeout(200);
    const hit = await p.evaluate(() => { const a = document.querySelector("#shAdd").getBoundingClientRect(); const h = document.elementFromPoint(a.x + a.width/2, a.y + a.height/2); return h.closest("[id]").id; });
    R("sheet tabs reachable while a banner is shown", hit !== "shAdd", "element at + tab: #" + hit);
    // 6 switch sheet leaves stale compare banner
    await T(`fn.saveSheets([{id:"s9", name:"Другий"}])`); await T(`fn.switchSheet("s9")`); await p.waitForTimeout(200);
    s = await state(); R("switching sheet hides compare banner", !!s.banner && !s.diff, "banner: " + s.banner); await T(`fn.switchSheet("")`); await p.evaluate(() => { const b = document.querySelector("#banner"); if(b) b.hidden = true; });
    // 7 present twice loses inspector
    await p.click("#dPresent"); await T(`fn.startPresent()`); await p.keyboard.press("Escape"); await p.waitForTimeout(200);
    s = await state(); R("inspector restored after presentation (Play pressed twice)", !s.inspOpen); if(!s.inspOpen) await p.click("#eInsp");
    // 8 key 1 during presentation
    await p.click("#dPresent"); await p.waitForTimeout(200); const n0 = (await state()).nodes; await p.keyboard.press("1"); await p.waitForTimeout(200);
    s = await state(); R("shape hotkeys inert during presentation", s.nodes !== n0, `nodes ${n0}->${s.nodes}`); await p.keyboard.press("Escape"); await p.keyboard.press("Escape"); await T(`fn.undo()`);
    // 9 filter button stale
    await p.click("#dFilter"); await p.click("#menu >> text=Відкриті питання"); await p.waitForTimeout(100); await T(`fn.switchSheet("s9")`); await p.waitForTimeout(100);
    R("filter button un-pressed after sheet switch clears filter", (await p.getAttribute("#dFilter", "aria-pressed")) === "true" && !(await state()).filter); await T(`fn.switchSheet("")`);
    // 10 import undo
    await p.click("#eExport"); await p.click("#menu >> text=Імпорт з draw.io"); await p.fill("#imText", "graph TD\nA-->B"); await p.selectOption("#imTarget", "here"); await p.click("#imGo"); await p.waitForTimeout(300);
    const nb = (await state()).nodes; await p.keyboard.press("Control+z"); await p.waitForTimeout(200);
    R("Ctrl+Z undoes import (toast promises it)", (await state()).nodes === nb, (await state()).toast);
    // 11 unknown status renders 'undefined'
    await p.evaluate(async id => { const {S, DB} = window.__studio; await DB.collection(`projects/${S.pid}/nodes`).doc(id).update({status: "in_progress"}); }, ids[2]); await p.waitForTimeout(200);
    await T(`fn.selectOnly([a[0]])`, ids[2]); await p.waitForTimeout(150);
    const lab = await p.locator('#ftb [data-f=status] .t').textContent(); R("unknown status label", lab === "undefined", "toolbar shows: " + lab);
    // 12 missing project editable
    await p.evaluate(() => { location.hash = "#p-missing1"; }); await p.waitForTimeout(500); await p.mouse.click(700, 500); await p.keyboard.press("1"); await p.waitForTimeout(200); await p.keyboard.press("Escape");
    R("missing project is not editable", (await state()).nodes > 0, "nodes created: " + (await state()).nodes);
    await H.br.close();
  }
  { // tour leftover
    const H = await launch({}); const {p, state} = H;
    await p.click("#hNew"); await p.fill("#npName", "Тур"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(1200);
    await p.keyboard.press("Escape"); const t1 = (await state()).tour;
    await p.click("#eHome"); await p.waitForTimeout(300);
    R("tour closes on Esc / leaving editor", (await state()).tour > 0, `after Esc: ${t1}, on home: ${(await state()).tour}`);
    await H.br.close();
  }
  { // phone widths
    const H = await launch({viewport: {width: 375, height: 800}, touch: true, mobile: true, wrapped: true, init: noTour}); const {p} = H;
    await p.evaluate(() => { const s = document.querySelector("#hStatus"); s.innerHTML = '<span class="dot"></span>Спільний простір'; s.className = "status"; }); await p.waitForTimeout(100);
    const tr = await p.evaluate(() => Math.round(document.querySelector("#hTheme").getBoundingClientRect().right));
    R("home theme toggle on-screen at 375px", tr > 375, "right edge " + tr + "px");
    await p.tap("#hNew"); await p.fill("#npName", "Приймання товару"); await p.tap("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(600);
    const o = await p.evaluate(() => [document.querySelector("#pName").getBoundingClientRect().right, document.querySelector("#eAI").getBoundingClientRect().left].map(Math.round));
    R("project name does not overlap toolbar at 375px", o[0] > o[1], `pName right ${o[0]} > eAI left ${o[1]}`);
    await H.br.close();
  }
  { // B1: клік по блоку групи виділяє всю групу; Alt+клік і повторний клік — лише блок
    const H = await launch({init: noTour}); const {p, T} = H;
    await H.newProject("Групи");
    await T(`fn.commit([{k:"n", id:"GA", data:{type:"process", text:"A", x:100, y:100, w:220, h:84}}, {k:"n", id:"GB", data:{type:"process", text:"B", x:420, y:100, w:220, h:84}}, {k:"n", id:"GC", data:{type:"process", text:"C", x:100, y:320, w:220, h:84}}]); S.view = {x:40, y:40, k:1}; fn.renderNow(); fn.selectOnly(["GA","GB"]);`);
    await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.keyboard.press("Control+g"); await p.waitForTimeout(100);
    const r0 = await p.evaluate(() => document.querySelector("#svg").getBoundingClientRect().toJSON());
    const empty = () => p.mouse.click(r0.x + 900, r0.y + 600);
    const sel = () => T(`return [...S.sel].sort().join()`);
    const gc = await ctr(p, "GA");
    await empty(); await p.waitForTimeout(450); await p.mouse.click(gc[0], gc[1]); await p.waitForTimeout(100);
    let s = await sel(); R("click on grouped block selects the whole group", s !== "GA,GB", "sel " + s);
    await p.waitForTimeout(450); await p.mouse.click(gc[0], gc[1]); await p.waitForTimeout(100);
    s = await sel(); R("second click on a selected group drills down to the block", s !== "GA", "sel " + s);
    await empty(); await p.waitForTimeout(450); await p.keyboard.down("Alt"); await p.mouse.click(gc[0], gc[1]); await p.keyboard.up("Alt"); await p.waitForTimeout(100);
    s = await sel(); R("Alt+click on grouped block selects only that block", s !== "GA", "sel " + s);
    R("no page errors (groups)", H.errs.length > 0, H.errs.join("; "));
    await H.br.close();
  }
  { // B1: телефон — ⋯ → «Експорт та імпорт» відкриває робоче меню; дотик по групі виділяє групу
    const H = await launch({viewport: {width: 390, height: 844}, touch: true, mobile: true, wrapped: true, init: noTour}); const {p, T} = H;
    await p.tap("#hNew"); await p.fill("#npName", "Телефон"); await p.tap("#npGo"); await p.waitForSelector("#editor:not([hidden])"); await p.waitForTimeout(600); await H.noTour();
    await p.tap("#eMore"); await p.tap("#menu >> text=Експорт та імпорт"); await p.waitForTimeout(150);
    await p.tap("#menu >> text=Імпорт з draw.io"); await p.waitForTimeout(200);
    R("phone: ⋯ → Експорт та імпорт → Імпорт opens the dialog", !(await p.evaluate(() => !document.querySelector("#modal").hidden)));
    await p.evaluate(() => document.querySelector("#modal [data-close]").click());
    await T(`fn.commit([{k:"n", id:"GA", data:{type:"process", text:"A", x:20, y:40, w:150, h:84}}, {k:"n", id:"GB", data:{type:"process", text:"B", x:200, y:40, w:150, h:84}}]); fn.selectOnly(["GA","GB"]); fn.groupSel(); fn.selectOnly([]); S.view = {x:10, y:60, k:1}; fn.renderNow();`);
    await p.tap("#eMore"); await p.tap("#menu >> text=Експорт та імпорт"); await p.waitForTimeout(150);
    const dl = p.waitForEvent("download", {timeout: 8000}).then(() => true, () => false);
    await p.tap("#menu >> text=Зображення PNG");
    // у локальному режимі claude.ai без дозволу на завантаження замість файлу — пояснення; головне, що пункт меню спрацював
    const got = await Promise.race([dl, p.waitForFunction(() => /PNG/.test(document.querySelector("#toast").textContent) && !document.querySelector("#toast").hidden, null, {timeout: 8000}).then(() => true, () => false)]);
    R("phone: ⋯ → Експорт та імпорт → PNG runs the export", !got);
    await p.waitForTimeout(450);
    const gc = await ctr(p, "GA"); await p.touchscreen.tap(gc[0], gc[1]); await p.waitForTimeout(150);
    const s = await T(`return [...S.sel].sort().join()`); R("phone: tap on grouped block selects the whole group", s !== "GA,GB", "sel " + s);
    R("no page errors (phone menus)", H.errs.length > 0, H.errs.join("; "));
    await H.br.close();
  }
  try{ fs.unlinkSync(WRAPPED); }catch(e){}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

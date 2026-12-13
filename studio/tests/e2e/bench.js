/*
 * Бенчмарк редактора: відкриття, перемальовування, перетягування, панорамування, масштаб, автовкладка
 * на схемах 500 / 2000 / 5000 блоків.  node tests/e2e/bench.js [розміри через кому]  (JSON у stdout наприкінці)
 */
const {chromium} = require("playwright");
const fs = require("fs"), os = require("os"), path = require("path");
const paths = require("./paths");
const {createApp} = require(paths.app);

const sizes = (process.argv[2] || "500,2000,5000").split(",").map(Number);
const stat = a => { const s = a.slice().sort((x, y) => x - y), q = p => s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : null; return {n: s.length, p50: q(.5), p95: q(.95), max: s.length ? +s[s.length - 1].toFixed(1) : null}; };

function makeProject(store, pid, N) {
  const ops = [{op: "set", col: "projects", id: pid, data: {name: "Бенч " + N, createdAt: Date.now(), updatedAt: Date.now(), rolesM: {r0: {name: "Склад", color: "green", ord: 0}, r1: {name: "Менеджер", color: "blue", ord: 1}}}}];
  const cols = Math.ceil(Math.sqrt(N / 2)), types = ["process", "process", "decision", "io", "system", "terminal"];
  for (let i = 0; i < N; i++) {
    const c = i % cols, r = Math.floor(i / cols), t = types[i % types.length];
    ops.push({op: "set", col: `projects/${pid}/nodes`, id: "n" + i, data: {type: t, text: `Крок ${i}: перевірити документи й погодити`, x: c * 300, y: r * 180, w: t === "decision" ? 210 : 220, h: t === "decision" ? 132 : 84, ...(i % 3 ? {who: i % 2 ? "Склад" : "Менеджер"} : {}), ...(i % 7 === 0 ? {status: "agreed"} : {})}});
    if (i > 0 && c > 0) ops.push({op: "set", col: `projects/${pid}/edges`, id: "e" + i, data: {from: "n" + (i - 1), to: "n" + i, route: "elbow", ...(i % 5 === 0 ? {label: "так"} : {})}});
    if (r > 0 && c === 0) ops.push({op: "set", col: `projects/${pid}/edges`, id: "v" + i, data: {from: "n" + (i - cols), to: "n" + i, route: "elbow"}});
  }
  for (let i = 0; i < ops.length; i += 5000) store.applyOps(ops.slice(i, i + 5000), {by: "bench"});
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-bench-"));
  const app = createApp({dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off", STUDIO_PASSWORD: "Bench-Pass-1", STUDIO_USER: "admin"}, log: {log() {}, error() {}}});
  await app.init(); await new Promise(r => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const login = await fetch(base + "/api/auth/login", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({login: "admin", password: "Bench-Pass-1"})});
  const sid = login.headers.getSetCookie()[0].split(";")[0].split("=");
  const br = await chromium.launch();
  const results = [];
  for (const N of sizes) {
    const pid = "bench" + N; makeProject(app.store, pid, N);
    const ctx = await br.newContext({viewport: {width: 1440, height: 900}});
    await ctx.addCookies([{name: sid[0], value: sid[1], url: base}]);
    await ctx.addInitScript(() => { try { localStorage.setItem("studio-tour-done", "1"); } catch (e) {} });
    const p = await ctx.newPage();
    const t0 = Date.now();
    await p.goto(base + "/#p-" + pid);
    await p.waitForFunction(n => window.__studio && window.__studio.S.nodes.size >= n && document.querySelectorAll("#gN [data-part=node]").length > 0, N, {timeout: 120000});
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const open = Date.now() - t0;
    await p.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
    const dom = await p.evaluate(() => document.querySelectorAll("#gN *, #gE *, #gZ *").length);
    // масштаб 100% у центрі схеми, як працює людина
    await p.evaluate(() => { const S = window.__studio.S; S.view = {x: 200, y: 150, k: 1}; S.perf.render.length = 0; S.perf.view.length = 0; });
    // 1) повне перемальовування з нуля (усі кеші скинуто) і повторне без змін
    const full = await p.evaluate(async () => { const {S, fn} = window.__studio; S.perf.render.length = 0; for (let i = 0; i < 5; i++) { if (fn.clearMeasureCaches) fn.clearMeasureCaches(); document.querySelector("#gN").innerHTML = ""; document.querySelector("#gE").innerHTML = ""; fn.renderNow(); } return S.perf.render.slice(); });
    const idle = await p.evaluate(async () => { const {S, fn} = window.__studio; S.perf.render.length = 0; for (let i = 0; i < 8; i++) fn.renderNow(); return S.perf.render.slice(); });
    // 2) віддалена зміна одного блока (як від іншого учасника)
    const remote = await p.evaluate(async () => { const {S, fn} = window.__studio; S.perf.render.length = 0; for (let i = 0; i < 10; i++) { const n = S.nodes.get("n5"); const m = {...n, text: n.text + "!"}; S.nodes.set("n5", m); S.allNodes.set("n5", m); S.ver++; fn.renderNow(); } return S.perf.render.slice(); });
    // 3) перетягування блока мишею
    await p.evaluate(() => { window.__studio.fn.renderNow(); });
    const box = await p.evaluate(() => { const el = document.querySelector('#gN [data-part=node][data-id="n1"]'); const r = el.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; });
    await p.evaluate(() => { window.__studio.S.perf.render.length = 0; });
    const frames = () => p.evaluate(() => { window.__fr = []; let last = performance.now(); const tick = t => { window.__fr.push(t - last); last = t; if (window.__fr.length < 100000 && !window.__frStop) requestAnimationFrame(tick); }; window.__frStop = false; requestAnimationFrame(tick); });
    const framesStop = () => p.evaluate(() => { window.__frStop = true; return window.__fr.slice(1); });
    await frames();
    const tDrag = Date.now();
    await p.mouse.move(box.x, box.y); await p.mouse.down();
    for (let i = 1; i <= 40; i++) await p.mouse.move(box.x + i * 6, box.y + i * 3);
    await p.mouse.up();
    const dragWall = Date.now() - tDrag;
    const drag = await p.evaluate(() => window.__studio.S.perf.render.slice());
    const dragFrames = await framesStop();
    // 4) панорамування колесом
    await p.evaluate(() => { window.__studio.S.perf.view.length = 0; window.__studio.S.perf.render.length = 0; });
    await p.mouse.move(700, 450);
    await frames();
    for (let i = 0; i < 60; i++) await p.mouse.wheel(i < 30 ? 0 : 60, 60);
    await p.waitForTimeout(300);
    const panFrames = await framesStop();
    const pan = await p.evaluate(() => ({view: window.__studio.S.perf.view.slice(), render: window.__studio.S.perf.render.slice()}));
    // 5) показати всю схему (масштаб дрібний — найважчий кадр)
    const fitAll = await p.evaluate(async () => { const {S, fn} = window.__studio; fn.fit(true, null, true); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); S.perf.render.length = 0; for (let i = 0; i < 3; i++) { fn.clearMeasureCaches(); document.querySelector("#gN").innerHTML = ""; fn.renderNow(); } return S.perf.render.slice(); });
    // 6) автовкладка: скільки головний потік заблоковано
    const layout = await p.evaluate(async () => {
      const {S, fn} = window.__studio; let worst = 0, last = performance.now(), stop = false;
      const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (!stop) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      const t0 = performance.now(); fn.autoLayout("TB");
      await new Promise(r => { const w = () => (S.anim || S.layoutBusy) ? setTimeout(w, 30) : r(); setTimeout(w, 50); });
      stop = true; return {total: +(performance.now() - t0).toFixed(0), longestFrame: +worst.toFixed(0)};
    });
    results.push({N, openMs: open, domNodes: dom, coldRender: stat(full), idleRender: stat(idle), remoteEdit: stat(remote), drag: {...stat(drag), wallMs: dragWall, frames: stat(dragFrames)}, pan: {view: stat(pan.view), renders: stat(pan.render), frames: stat(panFrames)}, fitAllRender: stat(fitAll), layout});
    console.error(`N=${N}: відкриття ${open} мс · DOM ${dom} · кадр з нуля p50 ${stat(full).p50} мс · без змін ${stat(idle).p50} мс · чужа зміна p50 ${stat(remote).p50} мс · перетягування: кадр рендера p95 ${stat(drag).p95} мс, інтервал кадрів p95 ${stat(dragFrames).p95} мс · панорама: інтервал кадрів p50 ${stat(panFrames).p50}/p95 ${stat(panFrames).p95} мс, перебудов ${pan.render.length} (p95 ${stat(pan.render).p95} мс) · уся схема ${stat(fitAll).p50} мс · автовкладка ${layout.total} мс, найдовший кадр ${layout.longestFrame} мс`);
    await ctx.close();
  }
  await br.close(); await app.close(); fs.rmSync(dir, {recursive: true, force: true});
  console.log(JSON.stringify(results, null, 1));
})().catch(e => { console.error(e); process.exit(1); });

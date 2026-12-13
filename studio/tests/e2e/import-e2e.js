// імпорт: draw.io (звичайний і стиснутий), Mermaid, Miro, Visio
const path = require("path"), fs = require("fs"); const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext();
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  const p = await ctx.newPage(); const errs = []; let fail = 0;
  p.on("pageerror", e => errs.push("PE " + e.message));
  const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
  await p.goto("file://" + PATHS.artifact); await p.waitForSelector("#home:not([hidden])");
  await p.click("#hNew"); await p.fill("#npName", "Імпорт"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
  const parse = async (file) => { const b = fs.readFileSync(path.join(PATHS.fixtures, file)); return p.evaluate(async arr => { const r = await window.__studio.fn.detectAndParse(new Uint8Array(arr).buffer, ""); return r; }, [...b]).catch(e => ({error: e.message})); };
  let r = await parse("plain.drawio"); ok(!r.error && r.nodes.length === 3 && r.edges.length === 2, "draw.io звичайний: 3 фігури, 2 стрілки " + (r.error || ""));
  ok(r.nodes.find(n => n.key === "a").type === "terminal" && r.nodes.find(n => n.key === "c").type === "decision" && r.nodes.find(n => n.key === "b").text === "Перевірити\nнаявність", "draw.io: типи фігур і текст з <br>");
  ok(r.nodes.find(n => n.key === "a").color === "green", "draw.io: колір fillColor → зелений");
  ok(r.edges[1].wp && r.edges[1].wp.length === 2 && r.edges[1].style === "dashed" && r.edges[1].arrow === "none", "draw.io: проміжні точки, пунктир, без стрілки");
  r = await parse("compressed.drawio"); ok(!r.error && r.nodes.length === 3, "draw.io стиснутий (deflate+base64): 3 фігури " + (r.error || ""));
  r = await parse("flow.mmd"); ok(!r.error && r.nodes.length === 6 && r.edges.length === 6, "Mermaid: 6 вузлів, 6 стрілок " + (r.error ? r.error : `(${r.nodes && r.nodes.length}/${r.edges && r.edges.length})`));
  if (!r.error) ok(r.nodes.find(n => n.key === "C").type === "decision" && r.nodes.find(n => n.key === "E").type === "system" && r.nodes.find(n => n.key === "F").type === "terminal" && r.edges.some(e => e.label === "ні") && r.edges.some(e => e.style === "dashed"), "Mermaid: {} ромб, [()] база, (()) кінець, підписи, пунктир");
  r = await parse("miro.json"); ok(!r.error && r.nodes.length === 3 && r.edges.length === 1 && r.edges[0].label === "далі", "Miro JSON: 3 фігури, з'єднання з підписом " + (r.error || ""));
  ok(!r.error && r.nodes.find(n => n.key === "2").type === "decision" && r.nodes.find(n => n.key === "3").type === "note" && r.nodes[0].x === 100, "Miro: типи й перерахунок центра в кут");
  r = await parse("sample.vsdx"); ok(!r.error && r.nodes.length === 2 && r.edges.length === 1, "Visio .vsdx: 2 фігури, 1 з'єднання " + (r.error || ""));
  if (!r.error) ok(r.nodes.find(n => n.key === "2").type === "decision" && r.nodes.find(n => n.key === "1").type === "terminal" && r.nodes.find(n => n.key === "1").y < r.nodes.find(n => n.key === "2").y, "Visio: типи за майстрами, вісь Y перевернуто");
  // вставка
  const ins = await p.evaluate(async () => { const f = window.__studio.fn, S = window.__studio.S; const res = await f.detectAndParse(new TextEncoder().encode("graph LR\nA-->B\nB-->C").buffer, ""); const r = f.insertImported(res, "new"); return {r, sheet: S.sheet, nodes: S.nodes.size, edges: S.edges.size, x: [...S.nodes.values()].map(n => n.x)}; });
  ok(ins.nodes === 3 && ins.edges === 2 && ins.sheet && new Set(ins.x).size === 3, "вставка Mermaid LR на новий аркуш з розкладкою dagre");
  const T = (f, ...a) => p.evaluate(([f, a]) => { const S = window.__studio.S, fn = window.__studio.fn; return (new Function("S", "fn", "a", f))(S, fn, a); }, [f, a]);
  // --- Mermaid: віяло &, звуження, >…], підграф = зона, --o, ~~~, {{питання}}, нерозпізнані рядки ---
  r = await p.evaluate(() => window.__studio.fn.parseMermaid(`flowchart TD
    subgraph Склад["Склад РЦ"]
      A([Заявка]) --> B[Перевірити]
    end
    B -->|Так| D[Зарезервувати] & E[Сповістити логіста]
    D & E --> H>Відвантаження]
    H --o I
    I ~~~ J
    q{{"Хто погоджує?"}}
    це взагалі не Mermaid`));
  const ek = r.edges.map(e => e.from + ">" + e.to).sort().join(",");
  ok(ek === "A>B,B>D,B>E,D>H,E>H,H>I", "Mermaid: & з обох боків, --o, ~~~ без стрілки " + ek);
  ok(r.nodes.find(n => n.key === "E").text === "Сповістити логіста" && r.nodes.find(n => n.key === "H").text === "Відвантаження", "Mermaid: підписи після & і в >…] не губляться");
  ok(r.nodes.find(n => n.key === "q").type === "question" && r.skipped === 1 && !r.nodes.some(n => n.key === "це"), "Mermaid: {{…}} — питання, незрозумілий рядок пораховано й не став блоком");
  const zn = r.nodes.find(n => n.type === "zone"); ok(zn && zn.text === "Склад РЦ" && r.nodes.find(n => n.key === "A").zone === zn.key && r.nodes.find(n => n.key === "B").zone === zn.key, "Mermaid: підграф стає зоною з учасниками");
  const zi = await p.evaluate(async () => { const f = window.__studio.fn, S = window.__studio.S; const res = f.parseMermaid("flowchart TD\nsubgraph W[Склад]\na1 --> a2\nend\na2 --> b1"); f.insertImported(res, "new"); const ns = [...S.nodes.values()], z = ns.find(n => n.type === "zone"), inZ = n => n.x >= z.x && n.y >= z.y && n.x + n.w <= z.x + z.w && n.y + n.h <= z.y + z.h; return {z:!!z, a1:inZ(ns.find(n => n.text === "a1")), a2:inZ(ns.find(n => n.text === "a2")), b1:inZ(ns.find(n => n.text === "b1"))}; });
  ok(zi.z && zi.a1 && zi.a2 && !zi.b1, "вставка Mermaid: зона оточує лише своїх учасників " + JSON.stringify(zi));
  const nz = await p.evaluate(() => { const r = window.__studio.fn.parseMermaid("flowchart LR\nsubgraph O[Outer]\n a --> b\n subgraph I[Inner]\n  c --> d\n end\n b --> c\nend\nsubgraph S2\n a --> e\nend"); return r.nodes.filter(n => n.type !== "zone").map(n => n.key + ":" + (n.zone || "")).join(","); });
  ok(nz === "a:O,b:O,c:I,d:I,e:S2", "Mermaid: блок лишається в першому (або вкладеному) підграфі, а не в останньому згаданому " + nz);
  // --- клієнт читає Mermaid, який віддає сервер (toMermaid), з тими самими типами й текстами ---
  {
    const {Model, toMermaid} = require(path.join(path.dirname(PATHS.app), "lib", "diagram.js"));
    const docs = {nodes: [["end", "terminal", "Кінець"], ["x1", "process", 'Крок "1" | a'], ["n-2", "question", "Хто?"], ["io", "io", "Дані"], ["db", "system", "1С"], ["d", "decision", "Є?"], ["nt", "note", "нотатка"]].map(([id, type, text], i) => ({id, data: {type, text, x: 0, y: i * 150, w: 220, h: 84}})),
      edges: [{id: "e1", data: {from: "x1", to: "end", label: "так"}}, {id: "e2", data: {from: "io", to: "x1", style: "dashed"}}, {id: "e3", data: {from: "x1", to: "n-2", arrow: "none"}}, {id: "e4", data: {from: "d", to: "db", label: "a|b"}}]};
    const store = {get: c => c === "projects" ? {name: "P"} : null, list: c => docs[c.split("/").pop()] || [], revOf: () => 1};
    const mm = toMermaid(new Model(store, "p"), "");
    const back = await p.evaluate(t => window.__studio.fn.parseMermaid(t), mm);
    const want = Object.fromEntries(docs.nodes.map(d => [d.id, d.data.type + ":" + d.data.text])), got = Object.fromEntries(back.nodes.map(n => [n.key, n.type + ":" + n.text]));
    ok(JSON.stringify(want) === JSON.stringify(Object.fromEntries(Object.keys(want).map(k => [k, got[k]]))), "клієнт розбирає toMermaid сервера: ті самі id, типи й тексти " + JSON.stringify(got));
    ok(back.edges.length === 4 && back.edges.some(e => e.from === "x1" && e.to === "end" && e.label === "так") && back.edges.some(e => e.from === "x1" && e.to === "n-2" && e.arrow === "none") && back.edges.some(e => e.label === "a|b") && back.edges.some(e => e.style === "dashed"), "клієнт: стрілки з toMermaid (підписи, без наконечника, пунктир)");
  }
  // --- draw.io: значення екрановано один раз, зони — контейнери, вигини й сторони переживають експорт і повторний імпорт ---
  await T(`fn.switchSheet(""); fn.commit([
    {k:"n", id:"dz", data:{type:"zone", text:"Склад", x:-40, y:-80, w:900, h:500, z:-1}},
    {k:"n", id:"d1", data:{type:"process", text:"Перевірити\\n**Обов'язково**: склад & ціна <100", who:"", x:0, y:0, w:220, h:84}},
    {k:"n", id:"d2", data:{type:"decision", text:"Є?", who:"", x:400, y:0, w:200, h:120}},
    {k:"e", id:"de1", data:{from:"d1", to:"d2", route:"elbow", style:"solid", arrow:"end", fromSide:"bottom", toSide:"left", fp:0.25, wp:[[110, 200], [300, 200]]}}], false, {keepSheet:true, force:true})`);
  const dx = await T(`return fn.toDrawio()`);
  const v1 = /<mxCell id="d1" value="([^"]*)"/.exec(dx)[1];
  ok((v1.match(/&lt;br&gt;/g) || []).length === 1 && !/&amp;lt;(br|b)&amp;gt;/.test(v1) && /&lt;b&gt;/.test(v1) && /склад &amp;amp; ціна &amp;lt;100/.test(v1), "draw.io: значення екрановано один раз, перенесення — один <br>, жирний — <b> " + v1);
  ok(/id="dz"[^>]*container=1/.test(dx) && /id="de1"[^>]*exitX=0\.25;exitY=1;[^>]*entryX=0;entryY=0\.5;/.test(dx) && /<Array as="points"><mxPoint x="110" y="200"\/>/.test(dx), "draw.io: зона-контейнер, exit/entry, проміжні точки");
  const rt = await p.evaluate(async x => { const r = await window.__studio.fn.parseDrawio(x); return {z:r.nodes.find(n => n.key === "dz").type, t:r.nodes.find(n => n.key === "d1").text, e:r.edges.find(e => e.from === "d1")}; }, dx);
  ok(rt.z === "zone" && rt.t === "Перевірити\nОбов'язково: склад & ціна <100" && rt.e.fromSide === "bottom" && rt.e.fp === .25 && rt.e.toSide === "left" && JSON.stringify(rt.e.wp) === "[[110,200],[300,200]]", "draw.io → draw.io: тип зони, текст, сторони й вигини збережено " + JSON.stringify(rt));
  // --- резервна копія JSON v2: аркуші, ролі, коментарі; відновлення в інший проєкт ---
  await T(`const id = "sB"; fn.saveSheets([...fn.sheetsOf(S.projects.get(S.pid)), {id, name:"Як буде"}]); fn.saveRoles([{id:"r1", name:"Склад", color:"teal"}, {id:"r2", name:"Логіст", color:"amber"}]);
    const ops = []; for(const sh of ["", id]) for(let i = 0; i < 3; i++) ops.push({k:"n", id:"bk" + sh + i, data:{type:"process", text:"Блок " + i, who:i ? "" : "Склад", x:i * 300, y:900, w:220, h:84, ...(sh ? {sheet:sh} : {})}});
    for(const nid of [...S.allNodes.keys()]) if(!/^bk/.test(nid)) ops.push({k:"n", id:nid, data:null});
    fn.commit(ops, false, {keepSheet:true, force:true});
    S.comments.set("cm1", {node:"bk0", text:"Хто перевіряє вночі?", at:Date.now(), by:S.me || ""});`);
  const bk = await T(`return fn.backupData()`);
  ok(bk.kind === "studio-project" && bk.version === 2 && bk.sheets.some(s => s.id === "sB" && s.name === "Як буде") && bk.roles.length === 2 && Object.keys(bk.nodes).length === 6 && bk.comments.cm1, "резервна копія v2: блоки всіх аркушів, аркуші, ролі, коментарі");
  await p.click("#eHome"); await p.waitForSelector("#home:not([hidden])");
  await p.click("#hNew"); await p.fill("#npName", "Відновлення"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
  await T(`fn.importBackup(a[0])`, bk);
  const rs = await T(`const p = S.projects.get(S.pid), sh = fn.sheetsOf(p); return {sheets:sh.map(s => s.name), per:[ "", ...sh.map(s => s.id)].map(id => [...S.allNodes.values()].filter(n => (n.sheet || "") === id).length), roles:fn.rolesOf(p).map(r => r.name).sort().join(","), comments:S.comments.size}`);
  ok(JSON.stringify(rs) === JSON.stringify({sheets:["Як буде"], per:[3, 3], roles:"Логіст,Склад", comments:1}), "відновлення копії v2: 2 аркуші по 3 блоки, ролі, коментар " + JSON.stringify(rs));
  // повторний імпорт тієї самої копії: аркуш «Як буде» використовується знову, порожні дублікати не з'являються
  await T(`fn.importBackup(a[0])`, bk);
  const rs2 = await T(`const p = S.projects.get(S.pid), sh = fn.sheetsOf(p); return {sheets:sh.map(s => s.name), per:[ "", ...sh.map(s => s.id)].map(id => [...S.allNodes.values()].filter(n => (n.sheet || "") === id).length)}`);
  ok(JSON.stringify(rs2) === JSON.stringify({sheets:["Як буде"], per:[3, 3]}), "повторний імпорт копії: без дубліката аркуша " + JSON.stringify(rs2));
  // вікно імпорту: "nodes": null не ламає підсумок і не стирає схему
  await p.click("#eExport"); await p.click('#menu .mi:has-text("Імпорт JSON")'); await p.waitForSelector("#imT");
  await p.fill("#imT", JSON.stringify({nodes:null, comments:{c1:{node:"a", text:"?"}}})); await p.click("#imGo"); await p.waitForTimeout(100);
  ok(await T(`return S.allNodes.size === 6`) && await p.evaluate(() => document.querySelector("#imSum").hidden), "імпорт JSON: \"nodes\": null — без підсумку й без заміни схеми");
  await p.keyboard.press("Escape");
  // стара копія ({nodes, edges}) з невідомим аркушем — блоки не звалюються на основний аркуш
  await T(`fn.importBackup({nodes:{o1:{type:"process", text:"a", x:0, y:0, w:220, h:84}, o2:{type:"process", text:"b", x:0, y:0, w:220, h:84, sheet:"sOld"}}, edges:{}})`);
  ok(await T(`const sh = fn.sheetsOf(S.projects.get(S.pid)), s2 = sh.find(s => s.name === "Аркуш 3"); return !!s2 && S.allNodes.get("o2").sheet === s2.id && !S.allNodes.get("o1").sheet`), "стара копія: невідомий аркуш створюється («Аркуш N»), а не зливається з основним");
  // відновлення версії після видалення аркуша створює аркуш знову (з колишньою назвою)
  await T(`fn.replaceAll({nodes:{v1:{type:"process", text:"main", x:0, y:0, w:220, h:84}, v2:{type:"process", text:"other", x:0, y:0, w:220, h:84, sheet:"sGone"}}, edges:{}}, [{id:"sGone", name:"Видалений"}])`);
  ok(await T(`const s = fn.sheetsOf(S.projects.get(S.pid)).find(s => s.name === "Видалений"); return !!s && S.allNodes.get("v2").sheet === s.id`), "відновлення версії: видалений аркуш створюється знову з назвою з версії");
  await T(`fn.saveVersion("з аркушем")`);
  ok(await T(`const v = S.versions.find(v => v.name === "з аркушем"); return !!v && v.sheets.some(s => s.name === "Видалений")`), "версія пам'ятає назви аркушів");
  console.log("помилки:", errs.length ? errs : "немає");
  await br.close(); process.exit(fail || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

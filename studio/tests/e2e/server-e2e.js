// e2e серверного режиму: node tests/e2e/server-e2e.js
const path = require("path"), fs = require("fs"), os = require("os");
const PATHS = require("./paths"); const {createApp} = require(PATHS.app);
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-"));
  const app = createApp({dataDir: dir, env: {NODE_ENV: "production", BACKUP_HOUR: "off"}, log: {log() {}, error() {}}});
  await app.init(); await new Promise(r => app.server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + app.server.address().port;
  const br = await chromium.launch({executablePath: "/opt/pw-browsers/chromium-1194/chrome-linux/chrome".replace(/.*/, p => fs.existsSync(p) ? p : undefined)}).catch(() => chromium.launch());
  const errs = []; let fail = 0, offline = false;
  const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
  const mk = async () => { const ctx = await br.newContext({viewport: {width: 1280, height: 800}}); const p = await ctx.newPage(); p.on("pageerror", e => errs.push(e.message)); p.on("console", m => m.type() === "error" && !/ERR_CERT|fonts\.|403 \(Forbidden\)|ERR_FAILED|fetch fail/.test(m.text()) && errs.push(m.text())); p.on("requestfailed", r => !/fonts\./.test(r.url()) && !offline && errs.push("REQFAIL " + r.url() + " " + r.failure().errorText)); return p; };
  const A = await mk();
  await A.goto(base); await A.waitForSelector("#authForm");
  ok(/адміністратора/.test(await A.textContent("#authForm h1")), "екран першого запуску");
  await A.fill("#auName", "Адмін"); await A.fill("#auLogin", "admin"); await A.fill("#auPass", "Adm1n-Pass!"); await A.click("#auGo");
  await A.waitForSelector("#home:not([hidden])",{timeout:8000}).catch(async e=>{console.log("ERRS",errs,(await A.content()).slice(-600));throw e}); await A.waitForFunction(() => document.querySelector("#hStatus").textContent.includes("Сервер"));
  ok(true, "вхід, головна відкрита");
  await A.click("#hNew"); await A.fill("#npName", "Тест синхронізації"); await A.click("#npGo");
  await A.waitForSelector("#editor:not([hidden])");
  const url = A.url();
  await A.dblclick("#svg", {position: {x: 500, y: 300}}).catch(() => {});
  await A.waitForTimeout(500);
  // друга вкладка від того ж користувача
  const B = await mk(); await B.goto(base + "/" + url.slice(url.indexOf("#"))).catch(() => {});
  await B.goto(url); await B.waitForSelector("#authForm").catch(() => {});
  ok(await B.$("#authForm") !== null, "нова сесія без cookie бачить екран входу");
  const cookies = await A.context().cookies(); await B.context().addCookies(cookies); await B.reload(); await B.waitForSelector("#editor:not([hidden])",{timeout:6000}).catch(async e=>{console.log("URL",url,B.url(),await B.evaluate(()=>JSON.stringify({pid:window.__studio&&window.__studio.S.pid,proj:window.__studio&&[...window.__studio.S.projects.keys()],ready:window.__studio&&window.__studio.ST.ready})),errs);throw e});
  const cnt = p => p.evaluate(() => window.__studio.S.nodes.size);
  const n0 = await cnt(B);
  // додаємо блок в A через клавіатуру/палітру
  await A.click('#pal button >> nth=0'); await A.waitForTimeout(600);
  await A.keyboard.press("Escape");
  await B.waitForFunction(n => window.__studio.S.nodes.size > n, n0, {timeout: 5000}).then(() => ok(true, "блок з'явився в іншій вкладці (реальний час)"), () => ok(false, "синхронізація блока між вкладками"));
  await A.evaluate(() => document.querySelectorAll(".tour").forEach(e => e.remove()));
  for(const tab of ["profile","users","tokens","backup","digest","integr","audit","data","agents"]){
    await A.evaluate(t => document.querySelector("#eSettings").click() , tab); await A.waitForSelector("[data-stab]");
    await A.click(`[data-stab="${tab}"]`); await A.waitForTimeout(350);
    const bad = await A.evaluate(() => !!document.querySelector("#setPane .auth-err"));
    ok(!bad, "вкладка налаштувань: " + tab); await A.keyboard.press("Escape"); await A.evaluate(() => document.querySelector("#modal [data-close]") && document.querySelector("#modal [data-close]").click());
  }
  // --- злиття паралельних правок: різні поля одного блока ---
  const bid = await A.evaluate(() => { const S = window.__studio.S; return [...S.nodes.keys()][0]; });
  await Promise.all([
    A.evaluate(id => { const {S, fn} = window.__studio; fn.commit([{k: "n", id, data: {...S.nodes.get(id), text: "Текст від A"}}]); }, bid),
    B.evaluate(id => { const {S, fn} = window.__studio; fn.commit([{k: "n", id, data: {...S.nodes.get(id), color: "green"}}]); }, bid)]);
  await A.waitForTimeout(900);
  const both = p => p.evaluate(id => { const n = window.__studio.S.nodes.get(id); return n.text === "Текст від A" && n.color === "green"; }, bid);
  ok(await both(A) && await both(B), "паралельні правки різних полів блока зливаються (текст від A + колір від B)");
  // --- курсори / присутність ---
  await A.evaluate(() => window.__studio.S.nroom && window.__studio.S.nroom.presence({x: 321, y: 123, sh: ""}));
  await B.waitForFunction(() => window.__studio.S.peers.some(p => p.presence && p.presence.x === 321), null, {timeout: 4000}).then(() => ok(true, "курсор іншого учасника доходить через сервер"), () => ok(false, "курсор іншого учасника"));
  // --- вкладення через сервер ---
  await A.evaluate(async id => { const c = document.createElement("canvas"); c.width = 120; c.height = 80; const x = c.getContext("2d"); x.fillStyle = "#c33"; x.fillRect(0, 0, 120, 80); const b = await new Promise(r => c.toBlob(r, "image/png")); await window.__studio.fn.attachFiles(id, [new File([b], "скрін.png", {type: "image/png"})]); }, bid);
  await B.waitForFunction(() => window.__studio.S.files.size === 1, null, {timeout: 5000}).then(() => ok(true, "вкладення завантажено на сервер і видно в іншій вкладці"), () => ok(false, "вкладення між вкладками"));
  const fileRes = await B.evaluate(async () => { const S = window.__studio.S, [id] = [...S.files.keys()]; const r = await fetch(`api/files/${S.pid}/${id}`); return {status: r.status, type: r.headers.get("content-type"), len: (await r.arrayBuffer()).byteLength}; });
  ok(fileRes.status === 200 && fileRes.type === "image/png" && fileRes.len > 50, "файл вкладення віддається сервером як image/png");
  // --- аркуші синхронізуються ---
  await A.evaluate(() => { const {S} = window.__studio; S.projects.get(S.pid); });
  await fetch(base + "/api/db/projects/" + url.split("#p-")[1], {method: "PATCH", headers: {"content-type": "application/json", cookie: cookies.map(c => c.name + "=" + c.value).join("; "), origin: base}, body: JSON.stringify({sheets: [{id: "s9", name: "Як буде"}]})});
  await B.waitForFunction(() => document.querySelectorAll("#sheets .sheet").length >= 3, null, {timeout: 4000}).then(() => ok(true, "новий аркуш з'являється в іншій вкладці"), () => ok(false, "синхронізація аркушів"));
  // --- велика вставка йде пакетами і не втрачається ---
  await A.evaluate(() => { const {S, fn} = window.__studio; const ops = []; for (let i = 0; i < 3000; i++) ops.push({k: "n", id: "bulk" + i, data: {type: "process", text: "Блок " + i, x: (i % 60) * 260, y: Math.floor(i / 60) * 120, w: 220, h: 84}}); fn.commit(ops); });
  await A.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 60000});
  const bulkCnt = await fetch(base + "/api/projects/" + url.split("#p-")[1] + "/export", {headers: {cookie: cookies.map(c => c.name + "=" + c.value).join("; ")}}).then(r => r.json()).then(j => Object.keys(j.nodes).filter(k => k.startsWith("bulk")).length);
  ok(bulkCnt === 3000, "вставка 3000 блоків дійшла на сервер повністю (" + bulkCnt + ")");
  // --- ролі й аркуші: одночасні додавання не затирають одне одного ---
  await Promise.all([
    A.evaluate(() => { const {fn, S} = window.__studio; fn.saveRoles([...fn.rolesOf(S.projects.get(S.pid)), {id: "rA", name: "Роль A", color: "blue"}]); fn.saveSheets([...fn.sheetsOf(S.projects.get(S.pid)), {id: "sA", name: "Аркуш A"}]); }),
    B.evaluate(() => { const {fn, S} = window.__studio; fn.saveRoles([...fn.rolesOf(S.projects.get(S.pid)), {id: "rB", name: "Роль B", color: "green"}]); fn.saveSheets([...fn.sheetsOf(S.projects.get(S.pid)), {id: "sB", name: "Аркуш B"}]); })]);
  await A.waitForTimeout(1000);
  const rs = p => p.evaluate(() => { const {fn, S} = window.__studio, pr = S.projects.get(S.pid); return [fn.rolesOf(pr).map(r => r.name).sort().join(), fn.sheetsOf(pr).map(r => r.name).sort().join()]; });
  const [ra, rb] = [await rs(A), await rs(B)];
  ok(ra[0].includes("Роль A") && ra[0].includes("Роль B") && ra[1].includes("Аркуш A") && ra[1].includes("Аркуш B") && ra.join() === rb.join(), "одночасне додавання ролей і аркушів двома учасниками зберігає обидва");
  // --- офлайн-черга: запис не проходить, зберігається в браузері й доходить після перезавантаження ---
  offline = true;
  await A.route("**/api/db/**", r => r.abort());
  await A.route("**/api/batch", r => r.abort());
  await A.evaluate(id => { const {S, fn} = window.__studio; fn.commit([{k: "n", id, data: {...S.nodes.get(id), text: "Записано офлайн"}}]); }, bid);
  await A.waitForTimeout(1500);
  const stored = await A.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("studio-outbox-v2:")).map(k => JSON.parse(localStorage.getItem(k)).items.length));
  ok(stored.length === 1 && stored[0] >= 1, "зміна без зв'язку збережена в черзі браузера");
  ok(/Немає зв.язку/.test(await A.evaluate(() => { const e = document.querySelector("#eStatus"); return e.textContent + " " + (e.dataset.tip || ""); })), "статус показує, що зміни чекають на зв'язок");
  await A.unroute("**/api/db/**"); await A.unroute("**/api/batch");
  await A.reload(); offline = false; await A.waitForSelector("#editor:not([hidden])");
  await A.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000});
  const srvText = await fetch(base + "/api/db/projects/" + url.split("#p-")[1] + "/nodes/" + bid, {headers: {cookie: cookies.map(c => c.name + "=" + c.value).join("; ")}}).then(r => r.json()).then(j => j.data.text);
  ok(srvText === "Записано офлайн", "після перезавантаження черга відновлена й зміна дійшла на сервер");
  // --- текст, набраний на полотні, не губиться при перезавантаженні ---
  {
    const wid = "bulk2999";
    await A.waitForFunction(id => window.__studio.S.nodes.has(id), wid, {timeout: 10000});
    await A.evaluate(id => { const {S, fn} = window.__studio; const n = S.nodes.get(id); S.view = {x:300 - n.x, y:300 - n.y, k:1}; fn.renderNow(); fn.selectOnly([]); }, wid);
    const c = await A.evaluate(id => { const r = document.querySelector(`#gN [data-part=node][data-id="${id}"]`).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, wid);
    await A.mouse.dblclick(c[0], c[1]); await A.waitForSelector(".editor-inp"); await A.keyboard.press("End"); await A.keyboard.type(" перевірити залишки у WMS");
    offline = true; await A.reload(); await A.waitForSelector("#editor:not([hidden])"); offline = false; // перерване перезавантаженням — не помилка
    await A.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 20000});
    const t = await fetch(base + "/api/db/projects/" + url.split("#p-")[1] + "/nodes/" + wid, {headers: {cookie: cookies.map(c => c.name + "=" + c.value).join("; ")}}).then(r => r.json()).then(j => j.data.text);
    ok(/WMS$/.test(t), "набраний на полотні текст дійшов на сервер після перезавантаження: " + t);
  }
  // --- агент через MCP: присутність на полотні, пропозиція з переглядом, відкат пакета ---
  {
    const ck = (await A.context().cookies()).map(c => c.name + "=" + c.value).join("; ");
    const hdr = {cookie: ck, "content-type": "application/json", origin: base};
    const tokR = await fetch(base + "/api/admin/tokens", {method: "POST", headers: hdr, body: JSON.stringify({name: "Claude", scope: "write"})}).then(r => r.json());
    const pid = url.split("#p-")[1];
    const mcp = (name, args) => fetch(base + "/mcp", {method: "POST", headers: {"content-type": "application/json", authorization: "Bearer " + tokR.token}, body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "tools/call", params: {name, arguments: args}})}).then(r => r.json()).then(j => JSON.parse(j.result.content[0].text));
    const r1 = await mcp("edit_diagram", {project: pid, summary: "Крок від агента", actions: [{do: "add_step", text: "Крок від агента", id: "agent1"}]});
    ok(r1.ok && r1.changeset, "агент змінив схему через MCP");
    await A.waitForFunction(() => window.__studio.S.nodes.has("agent1"), null, {timeout: 5000}).catch(() => {});
    await A.waitForSelector("#gO .agent-hl", {timeout: 5000}).then(() => ok(true, "людина бачить підсвітку «🤖 Claude змінює»"), () => ok(false, "підсвітка агента не з'явилася"));
    ok(/🤖/.test(await A.textContent("#eAvatars")), "агент у списку учасників");
    const r2 = await mcp("edit_diagram", {project: pid, propose: true, summary: "Додати перевірку", actions: [{do: "add_step", text: "Перевірка від агента", after: "agent1", id: "agent2"}]});
    ok(!!r2.proposal, "агент надіслав пропозицію");
    await A.waitForSelector("#propBar:not([hidden])", {timeout: 5000}).then(() => ok(true, "з'явилася кнопка пропозиції"), () => ok(false, "кнопки пропозиції немає"));
    await A.click("#propBar"); await A.click("[data-pv]");
    await A.waitForSelector("#pvA");
    ok(await A.evaluate(() => window.__studio.S.nodes.has("agent2") && !window.__studio.S.allNodes.has("agent2")), "попередній перегляд показує блок, якого ще немає в базі");
    await A.evaluate(() => { const S = window.__studio.S; S.__before = JSON.stringify([...S.allNodes.values()].map(n => [n.x, n.y, n.text])); });
    await A.keyboard.press("Control+z"); await A.waitForTimeout(300);
    ok(await A.evaluate(() => { const S = window.__studio.S; return S.__before === JSON.stringify([...S.allNodes.values()].map(n => [n.x, n.y, n.text])) && !!S.preview; }), "у перегляді пропозиції Ctrl+Z нічого не змінює");
    await A.click("#pvA");
    await A.waitForFunction(() => window.__studio.S.allNodes.has("agent2") && !window.__studio.S.preview, null, {timeout: 5000}).then(() => ok(true, "пропозицію прийнято, блок у схемі"), () => ok(false, "пропозиція не прийнялася"));
    await A.click("#eVersions"); await A.waitForSelector("#csList [data-csr]");
    ok((await A.textContent("#csList")).includes("Додати перевірку"), "пакети змін агента видно у «Версії»");
    await A.click("#csList [data-csr] >> nth=0"); await A.click("#csList [data-csr] >> nth=0");
    await A.waitForFunction(() => !window.__studio.S.allNodes.has("agent2"), null, {timeout: 5000}).then(() => ok(true, "відкат пакета прибрав блок агента"), () => ok(false, "відкат не спрацював"));
    await A.keyboard.press("Escape"); await A.evaluate(() => { const m = document.querySelector("#modal"); if(m && !m.hidden) document.querySelector("[data-close]").click(); });
  }
  // --- редактор з обмеженим доступом ---
  const cj = cookies.map(c => c.name + "=" + c.value).join("; ");
  const mkU = await fetch(base + "/api/admin/users", {method: "POST", headers: {"content-type": "application/json", cookie: cj, origin: base}, body: JSON.stringify({login: "ed", name: "Редактор", password: "Editor-Pass1", role: "editor", access: []})});
  ok(mkU.status === 201, "створено редактора без доступу до проєктів");
  const E = await mk(); await E.goto(base); await E.waitForSelector("#authForm"); await E.fill("#auLogin", "ed"); await E.fill("#auPass", "Editor-Pass1"); await E.click("#auGo");
  await E.waitForSelector("#home:not([hidden])"); await E.waitForFunction(() => window.__studio.S.projLoaded);
  ok(await E.evaluate(() => window.__studio.S.projects.size) === 0, "редактор без доступу не бачить чужих проєктів");
  const denied = await E.evaluate(async pid => (await fetch("api/db/projects/" + pid + "/nodes")).status, url.split("#p-")[1]);
  ok(denied === 403, "прямий запит до чужого проєкту → 403");
  // --- редактор позначає чужий коментар вирішеним; офлайн-«вирішено» не воскрешає видалений коментар ---
  {
    const pid = url.split("#p-")[1];
    const mkB = await fetch(base + "/api/admin/users", {method: "POST", headers: {"content-type": "application/json", cookie: cj, origin: base}, body: JSON.stringify({login: "bob", name: "Боб", password: "Bob-Pass-123", role: "editor"})});
    ok(mkB.status === 201, "створено редактора bob з доступом до проєктів");
    const addC = (id, text) => A.evaluate(([id, text, nid]) => { const {S, DB} = window.__studio; return DB.collection(`projects/${S.pid}/comments`).doc(id).set({node: nid, text, by: S.me, at: Date.now(), resolved: false}); }, [id, text, bid]);
    await addC("cm1", "Хто погоджує?"); await addC("cm2", "Буде видалено");
    const me = await A.evaluate(() => window.__studio.S.me);
    const Bo = await mk(); await Bo.goto(base); await Bo.waitForSelector("#authForm"); await Bo.fill("#auLogin", "bob"); await Bo.fill("#auPass", "Bob-Pass-123"); await Bo.click("#auGo");
    await Bo.waitForSelector("#home:not([hidden])"); await Bo.evaluate(pid => { localStorage.setItem("studio-tour-done", "1"); location.hash = "#p-" + pid; }, pid);
    await Bo.waitForSelector("#editor:not([hidden])"); await Bo.evaluate(() => document.querySelectorAll(".tour,.tour-ring").forEach(e => e.remove()));
    await Bo.waitForFunction(() => window.__studio.S.comments.has("cm1") && window.__studio.S.comments.has("cm2"), null, {timeout: 6000});
    await Bo.evaluate(id => { window.__studio.fn.selectOnly([id]); document.activeElement && document.activeElement.blur && document.activeElement.blur(); }, bid); await Bo.keyboard.press("c");
    await Bo.click('[data-cres="cm1"]'); await Bo.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 10000}); await Bo.waitForTimeout(200);
    const srvC = id => fetch(base + "/api/db/projects/" + pid + "/comments/" + id, {headers: {cookie: cj}}).then(r => r.status === 200 ? r.json().then(j => j.data) : null);
    const c1 = await srvC("cm1"); const we = await Bo.evaluate(() => window.__studio.writeErrors.slice());
    ok(c1 && c1.resolved === true && c1.by === me && we.length === 0, "редактор позначив чужий коментар вирішеним (автор лишився, помилок запису немає)" + (we.length ? ": " + JSON.stringify(we) : ""));
    const e0 = errs.length; offline = true; await Bo.route("**/api/db/**", r => r.abort()); await Bo.route("**/api/batch", r => r.abort());
    await Bo.click('[data-cres="cm2"]'); await Bo.waitForTimeout(400);
    await A.evaluate(() => { const {S, DB} = window.__studio; return DB.collection(`projects/${S.pid}/comments`).doc("cm2").delete(); });
    await Bo.unroute("**/api/db/**"); await Bo.unroute("**/api/batch"); await Bo.evaluate(() => dispatchEvent(new Event("online")));
    await Bo.waitForFunction(() => window.__studio.pending === 0, null, {timeout: 30000}); await Bo.waitForTimeout(300); offline = false;
    for(let i = errs.length - 1; i >= e0; i--) if(/404 \(Not Found\)/.test(errs[i])) errs.splice(i, 1); // update видаленого коментаря → 404, клієнт його пропускає
    ok(await srvC("cm2") === null, "«вирішено», надіслане офлайн, не воскрешає коментар, який автор тим часом видалив");
  }
  // API: створити viewer і перевірити read-only
  const r = await fetch(base + "/api/admin/users", {method: "POST", headers: {"content-type": "application/json", cookie: cookies.map(c => c.name + "=" + c.value).join("; "), origin: base}, body: JSON.stringify({login: "vw", name: "Глядач", password: "Viewer-Pass1", role: "viewer"})});
  ok(r.status === 201, "створено viewer");
  const V = await mk(); await V.goto(base); await V.waitForSelector("#authForm");
  await V.fill("#auLogin", "vw"); await V.fill("#auPass", "Viewer-Pass1"); await V.click("#auGo");
  await V.waitForSelector("#home:not([hidden])");
  ok(await V.evaluate(() => document.body.classList.contains("ro")), "viewer у режимі лише перегляд");
  // редактор не бачить «Видалити назавжди» (на сервері це може лише адміністратор), і клієнт не чистить кошик сам
  await E.evaluate(() => { location.hash = ""; }); await E.waitForSelector("#home:not([hidden])");
  await E.evaluate(() => { const {S, fn} = window.__studio; S.projects.set("trashX", {name:"Старий", deletedAt:Date.now() - 40 * 864e5, updatedAt:1}); fn.renderHome(); });
  await E.click("[data-hv=trash]").catch(() => {}); await E.waitForTimeout(300);
  ok(await E.evaluate(() => !!document.querySelector(".card.trashed [data-restore]") && !document.querySelector("[data-purge]") && window.__studio.S.projects.has("trashX")), "редактор: у кошику «Відновити» без «Видалити назавжди», клієнт не чистить кошик сам");
  await E.click('.card.trashed').catch(() => {}); await E.waitForTimeout(200);
  ok(await E.evaluate(() => ![...document.querySelectorAll("#menu button")].some(b => /назавжди/.test(b.textContent))), "редактор: у меню кошика немає «Видалити назавжди»");
  await E.keyboard.press("Escape");
  // перший запуск через проксі: сервер просить код налаштування, клієнт показує поле й надсилає його
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-setup-"));
    const app2 = createApp({dataDir: dir2, env: {NODE_ENV: "production", BACKUP_HOUR: "off"}, log: {log() {}, error() {}}});
    await app2.init(); await new Promise(r => app2.server.listen(0, "127.0.0.1", r));
    const base2 = "http://127.0.0.1:" + app2.server.address().port;
    const ctx2 = await br.newContext({viewport: {width: 1280, height: 800}, extraHTTPHeaders: {"x-forwarded-for": "203.0.113.7"}}); const P2 = await ctx2.newPage(); P2.on("pageerror", e => errs.push(e.message));
    await P2.goto(base2); await P2.waitForSelector("#authForm");
    ok(await P2.$("#auCode") !== null, "перший запуск через проксі: поле «Код налаштування»");
    await P2.fill("#auCode", "невірний"); await P2.fill("#auLogin", "boss"); await P2.fill("#auPass", "Boss-Pass-1"); await P2.click("#auGo");
    await P2.waitForSelector("#auErr:not([hidden])"); ok(/код/i.test(await P2.textContent("#auErr")), "невірний код: зрозуміла помилка");
    await P2.fill("#auCode", app2.getSetupToken()); await P2.click("#auGo");
    ok(await P2.waitForSelector("#home:not([hidden])", {timeout: 8000}).then(() => true, () => false), "правильний код: адміністратора створено, головна відкрита");
    await ctx2.close(); await app2.close(); fs.rmSync(dir2, {recursive: true, force: true});
  }
  console.log("помилки консолі:", errs.length ? errs : "немає");
  await br.close(); await app.close(); fs.rmSync(dir, {recursive: true, force: true});
  process.exit(fail || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

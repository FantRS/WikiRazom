// протокол: генерує .docx/.pdf/.md у OUT_DIR і перевіряє їх зовнішніми засобами
const path = require("path"), fs = require("fs"); const PATHS = require("./paths");
const {chromium} = require(process.env.PW || require("child_process").execSync("npm root -g").toString().trim() + "/playwright");
const OUT = process.env.OUT_DIR || require("os").tmpdir();
(async () => {
  const br = await chromium.launch(); const ctx = await br.newContext({viewport: {width: 1360, height: 860}});
  await ctx.route(/dagre/, r => r.fulfill({contentType: "application/javascript", body: fs.readFileSync(PATHS.dagre)}));
  await ctx.route(/fonts\.g/, r => r.abort());
  const p = await ctx.newPage(); const errs = []; p.on("pageerror", e => errs.push(e.message));
  await p.goto("file://" + PATHS.artifact); await p.waitForSelector("#home:not([hidden])");
  await p.click("#hNew"); await p.fill("#npName", "РЦ Черкаси (тест)"); await p.click("#npGo"); await p.waitForSelector("#editor:not([hidden])");
  await p.evaluate(() => document.querySelectorAll(".tour").forEach(e => e.remove()));
  await p.evaluate(() => { const f = window.__studio.fn; f.commit([
    {k:"n", id:"a", data:{type:"terminal", text:"Старт", who:"", x:80, y:40, w:200, h:60}},
    {k:"n", id:"b", data:{type:"process", text:"Замовлення постачальнику **на два склади**", who:"Закупівлі", x:80, y:160, w:240, h:100, status:"agreed", fields:{system:"1С", doc:"Замовлення", sla:"1 день", cost:500}}},
    {k:"n", id:"c", data:{type:"question", text:"Як ділити залишок між 120 і 130?", who:"", x:400, y:160, w:260, h:100, status:"discuss"}},
    {k:"n", id:"d", data:{type:"process", text:"Погодити формули надлишків", who:"Аналітика", x:80, y:320, w:240, h:90, task:{who:"Олена", due:"2026-11-10", done:false}}},
    {k:"n", id:"r", data:{type:"process", text:"Один документ на обидва склади", who:"", x:400, y:320, w:240, h:90, status:"rejected"}},
    {k:"e", id:"e1", data:{from:"a", to:"b", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"}},
    {k:"e", id:"e2", data:{from:"b", to:"d", route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"}}]); });
  const gen = await p.evaluate(async () => {
    const f = window.__studio.fn, o = {title:"Зустріч по РЦ Черкаси", date:"2026-11-02", people:"Дмитро\nОлена", agreed:1, open:1, rejected:1, tasks:1, comments:1, changes:1, table:1, scheme:1};
    const B = f.buildProtocol(o), toArr = async b => [...new Uint8Array(await b.arrayBuffer())];
    return {md: f.protocolMD(B), docx: await toArr(await f.protocolDOCX(B, true)), pdf: await toArr(await f.protocolPDF(B, true))};
  });
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, "protocol.md"), gen.md); fs.writeFileSync(path.join(OUT, "protocol.docx"), Buffer.from(gen.docx)); fs.writeFileSync(path.join(OUT, "protocol.pdf"), Buffer.from(gen.pdf));
  console.log("розміри: docx", gen.docx.length, "pdf", gen.pdf.length);
  let bad = 0; const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if(!c) bad++; };
  const docx = Buffer.from(gen.docx), pdf = Buffer.from(gen.pdf), md = gen.md;
  ok(!errs.length, "без помилок сторінки " + JSON.stringify(errs));
  // DOCX — zip: локальний заголовок PK\3\4, кінець центрального каталогу PK\5\6 і запис word/document.xml у каталозі
  const eocd = docx.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  ok(docx.slice(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])) && eocd > 0, "DOCX — zip-архів");
  const names = []; if(eocd > 0){ let off = docx.readUInt32LE(eocd + 16); const n = docx.readUInt16LE(eocd + 10);
    for(let i = 0; i < n && docx.readUInt32LE(off) === 0x02014b50; i++){ const fl = docx.readUInt16LE(off + 28), xl = docx.readUInt16LE(off + 30), cl = docx.readUInt16LE(off + 32); names.push(docx.slice(off + 46, off + 46 + fl).toString()); off += 46 + fl + xl + cl; } }
  ok(names.includes("word/document.xml") && names.includes("[Content_Types].xml"), "DOCX містить word/document.xml і [Content_Types].xml: " + names.join(", "));
  ok(pdf.slice(0, 5).toString() === "%PDF-" && /%%EOF\s*$/.test(pdf.slice(-32).toString("latin1")), "PDF починається з %PDF- і закінчується %%EOF");
  ok(md.startsWith("# Зустріч по РЦ Черкаси"), "MD: заголовок зустрічі");
  ok(/\n## Погоджено\n\n- Замовлення постачальнику на два склади/.test(md), "MD: розділ «Погоджено» з погодженим кроком");
  ok(/\n## Відкриті питання\n\n- Як ділити залишок між 120 і 130\?/.test(md), "MD: розділ «Відкриті питання»");
  ok(/\n## Відхилено\n\n- Один документ на обидва склади/.test(md), "MD: розділ «Відхилено»");
  ok(/\n## Задачі\n\n- Погодити формули надлишків — Олена/.test(md), "MD: задача з виконавцем");
  ok(/\| 2 \| Замовлення постачальнику на два склади \| Закупівлі \| 1С \| Замовлення \| 1 день \|/.test(md), "MD: таблиця процесу з полями даних");
  await br.close();
  if(bad){ console.log(md); process.exitCode = 1; }
})().catch(e => { console.error(e); process.exit(1); });

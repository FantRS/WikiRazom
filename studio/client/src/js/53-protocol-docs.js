/* ===================== протокол зустрічі, експорт у Word і PDF ===================== */
const CRC_T = (() => { const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8){ let c = 0xFFFFFFFF; for(let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function concatU8(list){ const out = new Uint8Array(list.reduce((s, c) => s + c.length, 0)); let o = 0; for(const c of list){ out.set(c, o); o += c.length; } return out; }
function zipStore(files){
  const enc = new TextEncoder(), chunks = [], central = []; let off = 0;
  for(const f of files){
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name); off += 30 + name.length + size;
  }
  const csize = central.reduce((s, c) => s + c.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return concatU8([...chunks, ...central, new Uint8Array(end.buffer)]);
}
/* --- зміст протоколу --- */
const shortTxt = (t, n = 160) => { const s = plainText(t).replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
function sheetNameOf(n){ const id = n.sheet || ""; if(!id) return ""; const s = sheetList().find(x => x.id === id); return s ? s.name : ""; }
function nodeLine(n){ return shortTxt(n.text) + (n.who ? " — " + n.who : "") + (sheetNameOf(n) ? " [" + sheetNameOf(n) + "]" : ""); }
function buildProtocol(o){
  const p = proj() || {}, B = [], nodes = [...S.allNodes.values()].filter(n => !["zone", "text"].includes(n.type)).sort((a, b) => (a.sheet || "").localeCompare(b.sheet || "") || a.y - b.y || a.x - b.x);
  const dateStr = o.date ? new Date(o.date + "T12:00").toLocaleDateString("uk-UA", {day:"numeric", month:"long", year:"numeric"}) : "";
  B.push({t:"h1", x:o.title || "Протокол зустрічі"});
  B.push({t:"meta", x:`Проєкт: ${p.name || ""}${dateStr ? " · Дата: " + dateStr : ""}`});
  if(o.people && o.people.trim()) B.push({t:"meta", x:"Учасники: " + o.people.trim().replace(/\s*\n\s*/g, ", ")});
  B.push({t:"meta", x:"Схема: " + blockLink()});
  const section = (title, items) => { if(!items.length) return; B.push({t:"h2", x:title}); items.forEach(x => B.push({t:"li", x})); };
  if(o.agreed) section("Погоджено", nodes.filter(n => n.status === "agreed" || n.status === "done").map(n => nodeLine(n) + (n.status === "done" ? " (зроблено)" : "")));
  if(o.open) section("Відкриті питання", [...nodes.filter(n => n.type === "question" && n.status !== "done" && n.status !== "rejected").map(nodeLine), ...nodes.filter(n => n.type !== "question" && n.status === "discuss").map(n => nodeLine(n) + " (обговорюється)")]);
  if(o.rejected) section("Відхилено", nodes.filter(n => n.status === "rejected").map(nodeLine));
  if(o.tasks) section("Задачі", nodes.filter(n => n.task && !n.task.done).sort((a, b) => String(a.task.due || "9").localeCompare(String(b.task.due || "9"))).map(n => `${shortTxt(n.text, 110)} — ${n.task.who || "без виконавця"}${n.task.due ? ", до " + n.task.due.split("-").reverse().join(".") : ""}`));
  if(o.comments){
    const items = [...S.comments.values()].filter(c => !c.resolved && S.allNodes.has(c.node)).sort((a, b) => (a.at || 0) - (b.at || 0)).map(c => `${whoName(c.by).replace(/ \(ви\)$/, "")}: ${shortTxt(c.text, 200)} (до «${shortTxt(S.allNodes.get(c.node).text, 50)}»)`);
    section("Відкриті коментарі", items);
  }
  if(o.changes){
    const since = Date.now() - 7 * 864e5, L = (S.log || []).filter(l => l.at >= since), sum = k => L.reduce((s, l) => s + (l[k] || 0), 0);
    if(L.length) { B.push({t:"h2", x:"Зміни у схемі за 7 днів"}); B.push({t:"p", x:`Додано блоків: ${sum("add")}, змінено: ${sum("mod")}, видалено: ${sum("del")}.`}); }
  }
  if(o.table){
    const rows = processRows();
    if(rows.length){ B.push({t:"h2", x:"Таблиця процесу"}); B.push({t:"table", head:["№", "Крок", "Хто", "Система", "Документ", "SLA", "Далі"], rows:rows.map(r => [String(r.no), shortTxt(r.text, 90), r.who, r.system, r.doc, r.sla, r.next])}); }
  }
  if(B.length <= 4 && !o.scheme) B.push({t:"p", x:"За вибраними розділами записів немає."});
  return B;
}
function protocolMD(B){
  return B.map(b => b.t === "h1" ? "# " + b.x + "\n" : b.t === "h2" ? "\n## " + b.x + "\n" : b.t === "li" ? "- " + b.x : b.t === "table" ? "\n| " + b.head.join(" | ") + " |\n|" + b.head.map(() => "---").join("|") + "|\n" + b.rows.map(r => "| " + r.map(c => String(c).replace(/\|/g, "/")).join(" | ") + " |").join("\n") : b.x + (b.t === "meta" ? "  " : "\n")).join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}
/* --- зображення схеми (завжди зі світлою темою) --- */
async function schemeCanvas(maxW = 2400){
  const root = document.documentElement, prev = root.getAttribute("data-app-theme");
  root.removeAttribute("data-app-theme"); let r; try{ r = exportSVGString(); } finally { if(prev) root.setAttribute("data-app-theme", prev); }
  if(!r) return null;
  const img = new Image(); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(r.s); await img.decode();
  const k = Math.min(2, maxW / r.W, 9000 / r.H), c = document.createElement("canvas"); c.width = Math.round(r.W * k); c.height = Math.round(r.H * k);
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.scale(k, k); x.drawImage(img, 0, 0);
  return c;
}
const canvasBytes = async (c, type, q) => new Uint8Array(await (await new Promise(r => c.toBlob(r, type, q))).arrayBuffer());
/* --- Word --- */
const xmlEsc = s => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/[&<>"]/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;"}[c]));
function docxParagraph(text, o = {}){
  return `<w:p><w:pPr>${o.style ? `<w:pStyle w:val="${o.style}"/>` : ""}<w:spacing w:after="${o.after ?? 80}"/>${o.ind ? `<w:ind w:left="${o.ind}" w:hanging="260"/>` : ""}</w:pPr><w:r><w:rPr>${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
}
function docxTable(b){
  const cell = (t, head, w) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="E7F6F2"/>' : ""}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr>${head ? "<w:b/>" : ""}<w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${xmlEsc(t)}</w:t></w:r></w:p></w:tc>`;
  const widths = [500, 3000, 1300, 1200, 1300, 800, 1500], sum = widths.reduce((a, c) => a + c, 0);
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${sum}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
    `<w:tr>${b.head.map((h, i) => cell(h, true, widths[i])).join("")}</w:tr>` + b.rows.map(r => `<w:tr>${r.map((c, i) => cell(c, false, widths[i])).join("")}</w:tr>`).join("") + `</w:tbl><w:p/>`;
}
async function protocolDOCX(B, withScheme){
  let body = ""; for(const b of B){
    if(b.t === "h1") body += docxParagraph(b.x, {style:"Title", after:120});
    else if(b.t === "h2") body += docxParagraph(b.x, {style:"Heading2", after:80});
    else if(b.t === "li") body += docxParagraph("•  " + b.x, {ind:360, after:60});
    else if(b.t === "meta") body += docxParagraph(b.x, {color:"5F6B7A", size:20, after:40});
    else if(b.t === "table") body += docxTable(b);
    else body += docxParagraph(b.x);
  }
  const files = []; let rels = "";
  if(withScheme){
    const c = await schemeCanvas(2400);
    if(c){
      const png = await canvasBytes(c, "image/png"); let cx = 5760000, cy = Math.round(cx * c.height / c.width); if(cy > 7900000){ cy = 7900000; cx = Math.round(cy * c.width / c.height); }
      files.push({name:"word/media/image1.png", data:png});
      rels = `<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`;
      body += docxParagraph("Схема", {style:"Heading2"}) + `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Схема"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="scheme.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId10"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    }
  }
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const enc = new TextEncoder(), X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const styles = `${X}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="uk-UA"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:b/><w:color w:val="0B6457"/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240"/></w:pPr><w:rPr><w:b/><w:color w:val="101828"/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="D0D5DD"/><w:left w:val="single" w:sz="4" w:color="D0D5DD"/><w:bottom w:val="single" w:sz="4" w:color="D0D5DD"/><w:right w:val="single" w:sz="4" w:color="D0D5DD"/><w:insideH w:val="single" w:sz="4" w:color="D0D5DD"/><w:insideV w:val="single" w:sz="4" w:color="D0D5DD"/></w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;
  const list = [
    {name:"[Content_Types].xml", data:enc.encode(`${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`)},
    {name:"_rels/.rels", data:enc.encode(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)},
    {name:"word/document.xml", data:enc.encode(`${X}<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`)},
    {name:"word/_rels/document.xml.rels", data:enc.encode(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels}</Relationships>`)},
    {name:"word/styles.xml", data:enc.encode(styles)}, ...files];
  return new Blob([zipStore(list)], {type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
}
/* --- PDF: сторінки малюються на полотні й вкладаються як JPEG (текст у PDF не виділяється) --- */
function pdfFromJpegs(pages){
  const enc = new TextEncoder(), out = [], offs = []; let pos = 0;
  const push = (x) => { const u = typeof x === "string" ? enc.encode(x) : x; out.push(u); pos += u.length; };
  const obj = (n, body) => { offs[n] = pos; push(`${n} 0 obj\n`); push(body); push("\nendobj\n"); };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const kids = pages.map((_, i) => 3 + i * 3);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${kids.map(k => k + " 0 R").join(" ")}] /Count ${pages.length} >>`);
  pages.forEach((pg, i) => {
    const pn = 3 + i * 3, cn = pn + 1, im = pn + 2, cs = `q ${pg.pw} 0 0 ${pg.ph} 0 0 cm /Im0 Do Q`;
    obj(pn, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pg.pw} ${pg.ph}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${cn} 0 R >>`);
    obj(cn, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
    offs[im] = pos; push(`${im} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`); push(pg.jpeg); push("\nendstream\nendobj\n");
  });
  const total = 3 + pages.length * 3, xref = pos;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for(let n = 1; n < total; n++) push(String(offs[n]).padStart(10, "0") + " 00000 n \n");
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(out, {type:"application/pdf"});
}
async function protocolPDF(B, withScheme){
  const W = 1240, H = 1754, M = 110, pages = []; let cv, cx, y;
  const newPage = () => { cv = document.createElement("canvas"); cv.width = W; cv.height = H; cx = cv.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, W, H); cx.textBaseline = "alphabetic"; y = M; pages.push(cv); };
  newPage();
  const draw = (text, size, weight, color, indent = 0, gap = 0) => {
    const f = `${weight} ${size}px ${FONT}`; cx.font = f; cx.fillStyle = color;
    const lines = wrap(text, size, weight, W - 2 * M - indent), lh = Math.round(size * 1.42);
    y += gap;
    for(const l of lines){ if(y + lh > H - M){ newPage(); cx.font = f; cx.fillStyle = color; } y += lh; cx.fillText(l, M + indent, y - lh * .25); }
  };
  for(const b of B){
    if(b.t === "h1") draw(b.x, 46, 700, "#0b6457", 0, 0);
    else if(b.t === "h2") draw(b.x, 32, 700, "#101828", 0, 30);
    else if(b.t === "li") draw("•  " + b.x, 25, 400, "#101828", 24, 6);
    else if(b.t === "meta") draw(b.x, 22, 400, "#5f6b7a", 0, 4);
    else if(b.t === "table") for(const r of b.rows) draw(r.filter(Boolean).map((c, i) => i === 0 ? "№" + c : c).join("  ·  "), 22, 400, "#344054", 24, 6);
    else draw(b.x, 25, 400, "#101828", 0, 8);
  }
  const jpegs = [];
  for(const c of pages) jpegs.push({jpeg:await canvasBytes(c, "image/jpeg", .92), w:c.width, h:c.height, pw:595, ph:842});
  if(withScheme){
    const sc = await schemeCanvas(2400);
    if(sc){
      const land = sc.width / sc.height > 1.15, PW = land ? 1754 : 1240, PH = land ? 1240 : 1754, page = document.createElement("canvas"); page.width = PW; page.height = PH;
      const x = page.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, PW, PH); x.fillStyle = "#101828"; x.font = `700 32px ${FONT}`; x.fillText("Схема", 80, 90);
      const k = Math.min((PW - 160) / sc.width, (PH - 200) / sc.height); x.drawImage(sc, 80, 130, sc.width * k, sc.height * k);
      jpegs.push({jpeg:await canvasBytes(page, "image/jpeg", .92), w:PW, h:PH, pw:land ? 842 : 595, ph:land ? 595 : 842});
    }
  }
  return pdfFromJpegs(jpegs);
}
/* Схема у PDF. Типово — сторінки A4 альбомної орієнтації (1754×1240 px ≈ 150 dpi): масштаб 1,25 дає текст блоків ≈ 9 pt.
   Схема, що вміщається на одну сторінку з таким масштабом, — одна сторінка. Сторінки ріжуться з векторного SVG (кожна малюється
   окремо), тож величезне полотно в пам'яті не потрібне. whole — давній варіант: увесь аркуш однією сторінкою (огляд) */
const PDF_TILE = {W:1754, H:1240, pw:842, ph:595, m:56, top:72, k:1.25, kMin:.6, maxPages:120};
async function schemePages(name){
  const root = document.documentElement, prev = root.getAttribute("data-app-theme");
  root.removeAttribute("data-app-theme"); let r; try{ r = exportSVGString(); } finally { if(prev) root.setAttribute("data-app-theme", prev); }
  if(!r) return null;
  const img = new Image(); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(r.s); await img.decode();
  const T = PDF_TILE, aw = T.W - 2 * T.m, ah = T.H - T.top - T.m, ov = 24; // ov — перекриття сусідніх сторінок (у px схеми), щоб лінії не губилися на стику
  const fit = Math.min(aw / r.W, ah / r.H), pagesAt = k => Math.ceil(Math.max(0, r.W - ov) / (aw / k - ov)) * Math.ceil(Math.max(0, r.H - ov) / (ah / k - ov));
  let k = fit >= T.k ? Math.min(2, fit) : T.k;
  while(k > T.kMin && pagesAt(k) > T.maxPages) k = Math.max(T.kMin, k * .9);
  const sw = fit >= k ? r.W : aw / k, sh = fit >= k ? r.H : ah / k, cols = fit >= k ? 1 : Math.ceil(Math.max(0, r.W - ov) / (sw - ov)), rows = fit >= k ? 1 : Math.ceil(Math.max(0, r.H - ov) / (sh - ov));
  const total = cols * rows, pages = [];
  for(let j = 0; j < rows; j++) for(let i = 0; i < cols; i++){
    const sx = Math.min(i * (sw - ov), Math.max(0, r.W - sw)), sy = Math.min(j * (sh - ov), Math.max(0, r.H - sh)), w = Math.min(sw, r.W), h = Math.min(sh, r.H);
    const c = document.createElement("canvas"); c.width = T.W; c.height = T.H; const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, T.W, T.H);
    x.drawImage(img, sx, sy, w, h, T.m, T.top, w * k, h * k);
    x.fillStyle = "#667085"; x.font = `600 20px ${FONT}`; x.textBaseline = "alphabetic";
    x.fillText(String(name || "").slice(0, 90), T.m, 44);
    if(total > 1){ const lab = `стор. ${pages.length + 1}/${total}` + (rows > 1 && cols > 1 ? ` · ряд ${j + 1}, стовпчик ${i + 1}` : ""); x.textAlign = "right"; x.fillText(lab, T.W - T.m, 44); x.textAlign = "left"; }
    pages.push({jpeg:await canvasBytes(c, "image/jpeg", .9), w:T.W, h:T.H, pw:T.pw, ph:T.ph});
  }
  return {pages, k};
}
async function exportSchemePDF(whole){
  if(exportBusy) return; exportBusy = true;
  try{
    toast("Готуємо PDF…"); await paintFirst();
    if(whole === true){
      const c = await schemeCanvas(3000); if(!c){ toast("Схема порожня"); return; }
      const pad = 40, page = document.createElement("canvas"); page.width = c.width + pad * 2; page.height = c.height + pad * 2;
      const x = page.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, page.width, page.height); x.drawImage(c, pad, pad);
      let jpeg; try{ jpeg = await canvasBytes(page, "image/jpeg", .93); }catch(e){ toast("Не вистачає пам'яті для такого великого зображення — спробуйте SVG"); return; }
      const s = 0.5; await saveFile(fname("pdf"), pdfFromJpegs([{jpeg, w:page.width, h:page.height, pw:Math.round(page.width * s), ph:Math.round(page.height * s)}]));
      return;
    }
    const sheet = sheetList().find(s => s.id === (S.sheet || "")), r = await schemePages(((proj() && proj().name) || "") + (sheetsOf(proj()).length && sheet ? " — " + sheet.name : ""));
    if(!r){ toast("Схема порожня"); return; }
    await saveFile(fname("pdf"), pdfFromJpegs(r.pages));
  } catch(e){ toast("Не вдалося створити PDF"); } finally { exportBusy = false; }
}
/* --- вікно протоколу --- */
function openProtocol(){
  const names = new Set(); if(S.me && S.prof[S.me]) names.add(S.prof[S.me].name);
  for(const p of S.peers) if(p.by && S.prof[p.by] && S.prof[p.by].name) names.add(S.prof[p.by].name);
  const today = new Date().toISOString().slice(0, 10), pn = (proj() && proj().name) || "";
  const cb = (k, t, on = true) => `<label class="chk"><input type="checkbox" data-po="${k}" ${on ? "checked" : ""}> ${t}</label>`;
  openModal(`<div class="dlg wide" role="dialog" aria-label="Протокол зустрічі" style="width:min(940px,100%)"><div class="dlg-h"><h2>Протокол зустрічі</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Збирається зі схеми автоматично: що погоджено, відкриті питання, задачі, коментарі й зміни. Перевірте текст і завантажте у потрібному форматі.</p>
    <div class="po-grid"><div class="po-form"><label class="lbl" for="poTitle">Назва</label><input class="fld" id="poTitle" value="${esc("Зустріч: " + pn)}" maxlength="120">
      <label class="lbl" for="poDate">Дата</label><input class="fld" id="poDate" type="date" value="${today}">
      <label class="lbl" for="poPeople">Учасники</label><textarea class="fld" id="poPeople" rows="3" placeholder="Кожен з нового рядка">${esc([...names].join("\n"))}</textarea>
      <div class="lbl">Що включити</div>${cb("agreed", "Погоджено")}${cb("open", "Відкриті питання")}${cb("rejected", "Відхилено")}${cb("tasks", "Задачі")}${cb("comments", "Відкриті коментарі")}${cb("changes", "Зміни за 7 днів")}${cb("table", "Таблиця процесу", false)}${cb("scheme", "Схема (зображення)")}</div>
    <div><label class="lbl">Попередній перегляд</label><pre class="pre" id="poPrev" style="max-height:52vh;min-height:280px"></pre></div></div></div>
    <div class="dlg-f"><button class="btn" data-close>Закрити</button><button class="btn" id="poCopy">Копіювати</button><button class="btn" id="poMd">Markdown</button><button class="btn" id="poPdf">PDF</button><button class="btn primary" id="poDocx">${ic("download", "sm")}Word (.docx)</button></div></div>`, m => {
    const opts = () => { const o = {title:$("#poTitle", m).value.trim(), date:$("#poDate", m).value, people:$("#poPeople", m).value}; $$("[data-po]", m).forEach(c => { o[c.dataset.po] = c.checked; }); return o; };
    const refresh = () => { $("#poPrev", m).textContent = protocolMD(buildProtocol(opts())); };
    $$("input,textarea", m).forEach(el => el.addEventListener("input", refresh)); $$("[data-po]", m).forEach(el => el.addEventListener("change", refresh)); refresh();
    const busy = (id, fn) => $(id, m).addEventListener("click", async ev => { const b = ev.currentTarget; b.disabled = true; try{ await fn(); }catch(e){ toast("Не вдалося створити файл"); console.error(e); }finally{ b.disabled = false; } });
    const base = () => fname("").replace(/\.$/, "") + " — протокол";
    busy("#poCopy", async () => { const t = protocolMD(buildProtocol(opts())); if(!(await copyText(t, "Протокол скопійовано"))) showCopyDialog(t, "Протокол зустрічі"); });
    busy("#poMd", async () => { await saveFile(base() + ".md", protocolMD(buildProtocol(opts()))); });
    busy("#poDocx", async () => { const o = opts(); await saveFile(base() + ".docx", await protocolDOCX(buildProtocol(o), o.scheme)); });
    busy("#poPdf", async () => { const o = opts(); await saveFile(base() + ".pdf", await protocolPDF(buildProtocol(o), o.scheme)); });
  });
}
$("#eProtocol").innerHTML = ic("task"); $("#eProtocol").addEventListener("click", openProtocol);

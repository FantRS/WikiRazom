/* ===================== text measuring ===================== */
const FONT = '"Onest", "Segoe UI", system-ui, sans-serif';
const mctx = document.createElement("canvas").getContext("2d");
const wcache = new Map();
/* ширина тексту: вимірювання дороге, тому кешується (ключ — шрифт + текст) */
const mcache = new Map(); let mfont = "";
/* після завантаження веб-шрифту всі виміри застаріли: скидаємо кеші тексту, геометрії й готового SVG */
function clearMeasureCaches(){ measureGen++; mcache.clear(); mcount = 0; wcache.clear(); rcache.clear(); mfont = ""; pmemo.clear(); htmlMemo.n.clear(); htmlMemo.e.clear(); obsGrid = null; }
/* чи може завантажений шрифт змінити виміри: лише Onest (ним міряється текст полотна) і лише якщо його unicode-range
   покриває символи зі схеми. Підмножини шрифту довантажуються ліниво (напр. latin-ext для одного символу в інтерфейсі),
   і повне перевимірювання тисяч блоків через них давало відчутну затримку посеред перетягування */
function fontAffects(faces){
  if(!faces || !S.pid) return true;
  const rs = [];
  for(const f of faces){ if(!/onest/i.test(f.family || "")) continue;
    for(const part of String(f.unicodeRange || "U+0-10FFFF").split(",")){ const m = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim()); if(!m) return true;
      const lo = parseInt(m[1].replace(/\?/g, "0"), 16), hi = m[2] ? parseInt(m[2], 16) : parseInt(m[1].replace(/\?/g, "f"), 16); rs.push([lo, hi]); } }
  if(!rs.length) return false;
  const seen = new Set(), scan = t => { if(!t) return false; for(const ch of typeof t === "string" ? t : JSON.stringify(t)){ const c = ch.codePointAt(0); if(seen.has(c)) continue; seen.add(c); for(const [a, b] of rs) if(c >= a && c <= b) return true; } return false; };
  for(const n of (S.allNodes || S.nodes).values()) if(scan(n.text) || scan(n.who) || scan(n.fields)) return true;
  for(const e of (S.allEdges || S.edges).values()) if(scan(e.label)) return true;
  const p = S.projects && S.projects.get(S.pid); return !!(p && (scan(p.rolesM) || scan(p.legend)));
}
/* кеш за шрифтом (без склеювання ключа на кожен вимір); переповнений — витісняються найстаріші записи, а не все одразу */
let mcount = 0;
function mw(t, f){
  let fc = mcache.get(f); if(!fc) mcache.set(f, fc = new Map());
  let v = fc.get(t);
  if(v === undefined){ if(mfont !== f){ mctx.font = f; mfont = f; } v = mctx.measureText(t).width;
    if(mcount >= 60000){ const [f0, m0] = mcache.entries().next().value; m0.delete(m0.keys().next().value); mcount--; if(!m0.size && f0 !== f) mcache.delete(f0); }
    fc.set(t, v); mcount++; }
  return v;
}
function wrap(text, size, weight, maxW){
  const key = size + "|" + weight + "|" + Math.round(maxW) + "|" + text;
  if(wcache.has(key)) return wcache.get(key);
  const f = `${weight} ${size}px ${FONT}`, spW = mw(" ", f); const out = [];
  for(const para of String(text || "").split("\n")){
    if(!para.trim()){ out.push(""); continue; }
    let line = "";
    const toks = [];
    for(const w0 of para.split(/\s+/).filter(Boolean)){
      if(w0.includes("-") && mw(w0, f) > maxW){ w0.split(/(?<=-)/).forEach((pc, i) => toks.push([pc, i === 0])); }
      else toks.push([w0, true]);
    }
    // ширина рядка накопичується з ширин слів (вони кешуються), а не вимірюється для кожного нового префікса
    let lw = 0;
    for(const [w, sp] of toks){
      const ww = mw(w, f), add = line ? (sp ? spW : 0) + ww : ww;
      if(lw + add <= maxW){ line = line ? line + (sp ? " " : "") + w : w; lw += add; continue; }
      if(line) out.push(line);
      if(ww > maxW){ let ch = "", cw = 0; for(const c of w){ const c1 = mw(c, f); if(cw + c1 > maxW && ch){ out.push(ch); ch = c; cw = c1; } else { ch += c; cw += c1; } } line = ch; lw = cw; }
      else { line = w; lw = ww; }
    }
    out.push(line);
  }
  if(wcache.size > 30000) wcache.clear();
  wcache.set(key, out); return out;
}
/* ---- форматований текст: **жирний**, _курсив_, [текст](https://…), рядки «- » як список ---- */
const RICH_RE = /\*\*[^*\n]{1,200}\*\*|(?:^|[\s(])_[^_\n]{1,200}_(?=$|[\s).,;:!?])|\[[^\[\]\n]{1,200}\]\((?:https?:\/\/|mailto:)[^)\s]{1,500}\)|^[ \t]{0,8}[-•] /m;
const icache = new Map();
const isRich = t => { t = String(t || ""); let v = icache.get(t); if(v === undefined){ v = t.length < 6000 && RICH_RE.test(t); if(icache.size > 30000) icache.clear(); icache.set(t, v); } return v; };
function parseRuns(s){
  const out = [], re = /\*\*([^*\n]{1,200})\*\*|(^|[\s(])_([^_\n]{1,200})_(?=$|[\s).,;:!?])|\[([^\[\]\n]{1,200})\]\(((?:https?:\/\/|mailto:)[^)\s]{1,500})\)/g;
  let last = 0, m; const plain = t => { if(t) out.push({t}); };
  while((m = re.exec(s))){
    if(m[1] !== undefined){ plain(s.slice(last, m.index)); out.push({t:m[1], b:1}); }
    else if(m[3] !== undefined){ plain(s.slice(last, m.index) + m[2]); out.push({t:m[3], i:1}); }
    else { plain(s.slice(last, m.index)); out.push({t:m[4], a:m[5]}); }
    last = re.lastIndex;
  }
  plain(s.slice(last)); return out;
}
const rcache = new Map();
function mergeRuns(line){
  const out = [];
  for(const a of line){ const p = out[out.length - 1]; if(p && !!p.b === !!a.b && !!p.i === !!a.i && p.a === a.a) p.t += a.t; else out.push({t:a.t, b:a.b, i:a.i, a:a.a}); }
  return out;
}
function wrapRich(text, size, weight, maxW){
  const key = size + "|" + weight + "|" + Math.round(maxW) + "|" + text;
  if(rcache.has(key)) return rcache.get(key);
  const fnt = r => `${r.i ? "italic " : ""}${r.b ? 700 : weight} ${size}px ${FONT}`;
  const out = [];
  for(const para0 of String(text || "").split("\n")){
    let para = para0, bullet = false; const bm = /^\s*[-•]\s+(.*)$/.exec(para);
    if(bm){ bullet = true; para = bm[1]; }
    if(!para.trim() && !bullet){ out.push([]); continue; }
    const runs = parseRuns(para);
    const atoms = [];
    for(const r of runs) for(const p of r.t.split(/(\s+)/)) if(p){ const sp = /^\s+$/.test(p); atoms.push({t:sp ? " " : p, sp, b:r.b, i:r.i, a:r.a}); }
    // пункт списку: «• » не лишається сам у рядку (перше слово, що не влазить, ріжеться по літерах у тому ж рядку), наступні рядки — з відступом
    const ind = bullet ? {t:"\u00a0\u00a0\u00a0"} : null, indW = ind ? mw(ind.t, fnt(ind)) : 0;
    let line = bullet ? [{t:"• "}] : [], wd = bullet ? mw("• ", fnt({})) : 0, lead = line.length;
    const flush = () => { while(line.length > lead && line[line.length - 1].sp) line.pop(); out.push(mergeRuns(line)); line = ind ? [{...ind}] : []; wd = indW; lead = line.length; };
    for(const at of atoms){
      const w = mw(at.t, fnt(at));
      if(at.sp){ if(line.length > lead){ line.push(at); wd += w; } continue; }
      if(wd + w > maxW && line.length > lead) flush();
      if(wd + w > maxW){ const fa = fnt(at); let ch = "", cw = wd; for(const c of at.t){ const c1 = mw(c, fa); if(cw + c1 > maxW && ch){ line.push({...at, t:ch}); flush(); ch = c; cw = wd + c1; } else { ch += c; cw += c1; } } line.push({...at, t:ch}); wd = cw; continue; }
      line.push(at); wd += w;
    }
    flush();
  }
  if(rcache.size > 20000) rcache.clear();
  rcache.set(key, out); return out;
}
/* рядки тексту: масив рядків (звичайний текст) або масив масивів «ділянок» (форматований) */
function linesOf(text, size, weight, maxW){ return isRich(text) ? wrapRich(text, size, weight, maxW) : wrap(text, size, weight, maxW); }
function extractLinks(text){
  const out = [], seen = new Set(); const t = String(text || "").slice(0, 6000);
  for(const m of t.matchAll(/\[([^\[\]\n]{1,200})\]\(((?:https?:\/\/|mailto:)[^)\s]{1,500})\)/g)) if(!seen.has(m[2])){ seen.add(m[2]); out.push({label:m[1], url:m[2]}); }
  for(const m of t.replace(/\[[^\[\]\n]{1,200}\]\([^)\s]{1,500}\)/g, " ").matchAll(/https?:\/\/[^\s)]{1,500}/g)) if(!seen.has(m[0])){ seen.add(m[0]); out.push({label:m[0].replace(/^https?:\/\//, "").slice(0, 40), url:m[0]}); }
  return out;
}

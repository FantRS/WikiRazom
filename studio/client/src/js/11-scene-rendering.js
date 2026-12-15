/* ===================== scene rendering ===================== */
function textSVG(lines, box, size, weight, fill, al, topOffset){
  const lh = size * 1.32, total = lines.length * lh;
  const top = topOffset != null ? topOffset : box.y + (box.h - total)/2;
  const x = al === "l" ? box.x : box.x + box.w/2;
  return `<text font-family='${FONT}' font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${al === "l" ? "start" : "middle"}" pointer-events="none">` +
    lines.map((l,i) => `<tspan x="${x}" y="${(top + i*lh + size*.98).toFixed(1)}">${lineSVG(l)}</tspan>`).join("") + `</text>`;
}
function lineSVG(l){
  if(typeof l === "string") return esc(l) || " ";
  if(!l.length) return " ";
  return l.map(r => { const at = (r.b ? ' font-weight="700"' : "") + (r.i ? ' font-style="italic"' : "") + (r.a ? ' fill="var(--accent)" text-decoration="underline"' : ""); return at ? `<tspan${at}>${esc(r.t)}</tspan>` : esc(r.t); }).join("");
}
function ellipsize(l){
  if(typeof l === "string") return l.replace(/\s*\S{0,3}$/, "") + "…";
  const c = l.map(r => ({...r})); if(c.length) c[c.length - 1].t = c[c.length - 1].t.replace(/\s*\S{0,3}$/, ""); c.push({t:"…"}); return c;
}
function roleColor(name){ const p = proj(); const r = p && rolesOf(p).find(r => r.name === name); return r ? r.color : "grey"; }
function nodeSVG(id, n, exp){
  const t = n.type, c = colorOf(n), F = `var(--k-${safeCol(c)}-f)`, St = `var(--k-${safeCol(c)}-s)`, Ink = `var(--k-${safeCol(c)}-i)`;
  const {x, y, w, h} = n; const sw = 1.5;
  const common = `fill="${F}" stroke="${St}" stroke-width="${sw}" stroke-linejoin="round"`;
  let s = "";
  switch(t){
    case "decision": s = `<path d="M${x+w/2} ${y}L${x+w} ${y+h/2}L${x+w/2} ${y+h}L${x} ${y+h/2}Z" ${common}/>`; break;
    case "terminal": s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(h/2, w/2)}" ${common}/>`; break;
    case "io": { const k = Math.min(18, w*.12); s = `<path d="M${x+k} ${y}H${x+w}L${x+w-k} ${y+h}H${x}Z" ${common}/>`; break; }
    case "system": { const ry = Math.min(10, h*.15); s = `<path d="M${x} ${y+ry}V${y+h-ry}A${w/2} ${ry} 0 0 0 ${x+w} ${y+h-ry}V${y+ry}Z" ${common}/><ellipse cx="${x+w/2}" cy="${y+ry}" rx="${w/2}" ry="${ry}" ${common}/>`; break; }
    case "note": s = `<path d="M${x} ${y}H${x+w-16}L${x+w} ${y+16}V${y+h}H${x}Z" ${common}/><path d="M${x+w-16} ${y}V${y+16}H${x+w}" fill="none" stroke="${St}" stroke-width="${sw}" stroke-linejoin="round"/>`; break;
    case "question": s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" ${common} stroke-dasharray="7 5"/>`; break;
    case "text": s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent" stroke="none"/>`; break;
    default: s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" ${common}/>`;
  }
  if(t !== "text" && t !== "question") s = `<g transform="translate(0 2)" pointer-events="none">${s.replace(/fill="[^"]*"/g, 'fill="var(--node-shadow)"').replace(/stroke="[^"]*"/g, 'stroke="none"')}</g>` + s;
  const size = n.fs || (t === "text" ? 18 : 14), weight = t === "text" || t === "terminal" || t === "decision" ? 600 : 500;
  const box = textBox(n); const fill = t === "text" ? "var(--ink)" : Ink;
  const hasChip = n.who && t !== "text";
  const chipH = hasChip ? 22 : 0;
  const lh = size * 1.32;
  const maxLines = Math.max(1, Math.floor((box.h - chipH) / lh));
  let lines = linesOf(n.text, size, weight, Math.max(20, box.w));
  if(lines.length > maxLines){ lines = lines.slice(0, maxLines); lines[maxLines-1] = ellipsize(lines[maxLines-1]); }
  const total = chipH + lines.length * lh;
  const top = box.y + Math.max(0, (box.h - total)/2);
  let chip = "";
  if(hasChip){
    const rc = roleColor(n.who); const cw = mw(n.who, `600 11.5px ${FONT}`) + 18;
    const cx = box.al === "l" ? box.x : box.x + box.w/2 - cw/2;
    chip = `<rect x="${cx}" y="${top}" width="${cw}" height="18" rx="9" fill="var(--k-${safeCol(rc)}-f)" stroke="var(--k-${safeCol(rc)}-s)" stroke-width="1"/><text x="${cx + cw/2}" y="${top + 12.6}" font-family='${FONT}' font-size="11.5" font-weight="600" fill="var(--k-${safeCol(rc)}-i)" text-anchor="middle" pointer-events="none">${esc(n.who)}</text>`;
  }
  const txt = textSVG(lines, box, size, weight, fill, box.al, top + chipH);
  let badges = "";
  if(n.locked && !exp) badges += `<g pointer-events="none" transform="translate(${x - 9} ${y - 9})"><circle cx="9" cy="9" r="9" fill="var(--surface)" stroke="var(--border-2)" stroke-width="1"/><g transform="translate(3.6 3.4) scale(.45)" fill="none" stroke="var(--ink-2)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${IP.lock}</g></g>`; // заблоковано
  if(n.status && STATUS_BADGE[n.status]){ const [bc, ch] = STATUS_BADGE[n.status]; badges += `<g pointer-events="none"><circle cx="${x+w-3}" cy="${y+3}" r="10" fill="var(--k-${safeCol(bc)}-s)" stroke="var(--canvas)" stroke-width="2"/><text x="${x+w-3}" y="${y + (ch.length > 1 ? 6.4 : 7.2)}" font-family='${FONT}' font-size="${ch.length > 1 ? 8 : 12}" font-weight="700" fill="var(--surface)" text-anchor="middle"${ch.length > 1 ? ' letter-spacing="-1.5"' : ""}>${ch}</text></g>`; }
  if(n.details && !exp){ badges += `<g pointer-events="none" opacity=".75"><rect x="${x+w-(n.status ? 44 : 26)}" y="${y+7}" width="18" height="12" rx="3" fill="none" stroke="${St}" stroke-width="1.2"/><path d="M${x+w-(n.status ? 40 : 22)} ${y+10.5}h10M${x+w-(n.status ? 40 : 22)} ${y+13.5}h7" stroke="${St}" stroke-width="1.2"/></g>`; }
  const lb = n.link && linkBadge(n, t === "decision" ? 0 : w/2 - 12);
  if(lb){
    const lp = lb.ok, lbl = lb.lbl, lw = mw(lbl, `600 11px ${FONT}`) + 30;
    const lx = t === "decision" ? x + w/2 - lw/2 : x + w - lw - 8, ly = y + h - 11;
    badges += `<g data-part="link" data-id="${id}">${lb.full ? `<title>${esc(lb.full)}</title>` : ""}<rect x="${lx}" y="${ly}" width="${lw}" height="22" rx="11" fill="${lp ? "var(--accent)" : "var(--k-grey-s)"}"/><path d="M${lx+11} ${ly+15}l6-7M${lx+13} ${ly+8}h4v4" fill="none" stroke="var(--accent-ink)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><text x="${lx+22}" y="${ly+15}" font-family='${FONT}' font-size="11" font-weight="600" fill="var(--accent-ink)">${esc(lbl)}</text></g>`;
  }
  if(n.icon && IP[n.icon] && t !== "zone" && t !== "text" && box.w > 66){ badges += `<g transform="translate(${box.x - 26} ${y + h/2 - 10}) scale(.84)" fill="none" stroke="${St}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" pointer-events="none">${IP[n.icon]}</g>`; }
  if(n.locked && !exp && t !== "text") badges += lockBadge(x, y);
  const num = S.nums && S.nums.get(id);
  if(num){ const nw = mw(String(num), `700 11px ${FONT}`) + 12; badges += `<g pointer-events="none"><rect x="${x - 8}" y="${y - 9}" width="${nw}" height="19" rx="9.5" fill="var(--ink)"/><text x="${x - 8 + nw/2}" y="${y + 4.5}" font-family='${FONT}' font-size="11" font-weight="700" fill="var(--surface)" text-anchor="middle">${num}</text></g>`; }
  badges += fieldPills(x, y, n, id);
  const il = !exp && inLinks().has(id) && inLinkLabel(id); if(il){ const iw = mw(il, `600 10.5px ${FONT}`) + 14; badges += `<g pointer-events="none"><rect x="${x + w - iw}" y="${y - 26}" width="${iw}" height="17" rx="8.5" fill="var(--accent-soft)" stroke="var(--accent)"/><text x="${x + w - iw/2}" y="${y - 14}" font-family='${FONT}' font-size="10.5" font-weight="600" fill="var(--accent)" text-anchor="middle">${esc(il)}</text></g>`; }
  const rx = !exp && S.rcount && S.rcount.get(id);
  let bx0 = x + 10;
  if(!exp && n.task){ const tl = (n.task.done ? "✓ " : "") + (n.task.who || "Задача") + (n.task.due ? " · " + n.task.due.slice(5).split("-").reverse().join(".") : ""); const tw = Math.min(180, mw(tl, `600 11px ${FONT}`) + 14); const late = !n.task.done && n.task.due && n.task.due < new Date().toISOString().slice(0,10); badges += `<g pointer-events="none"><rect x="${bx0}" y="${y + h - 9}" width="${tw}" height="18" rx="5" fill="${n.task.done ? "var(--k-green-s)" : late ? "var(--k-red-s)" : "var(--k-blue-s)"}"/><text x="${bx0 + tw/2}" y="${y + h + 4}" font-family='${FONT}' font-size="11" font-weight="600" fill="var(--badge-ink)" text-anchor="middle">${esc(tl.length > 26 ? tl.slice(0, 25) + "…" : tl)}</text></g>`; bx0 += tw + 4; }
  if(rx){ let ox = bx0; for(const [k, v] of Object.entries(rx)){ if(!v) continue; const lab = REACT[k][0] + " " + v; const rw = mw(lab, `600 11px ${FONT}`) + 12; badges += `<g data-part="react" data-id="${id}"><rect x="${ox}" y="${y + h - 9}" width="${rw}" height="18" rx="9" fill="var(--surface)" stroke="var(--border-2)"/><text x="${ox + rw/2}" y="${y + h + 4}" font-family='${FONT}' font-size="11" font-weight="600" fill="var(--ink-2)" text-anchor="middle" pointer-events="none">${lab}</text></g>`; ox += rw + 4; } }
  const fc = !exp && S.fcount && S.fcount.get(id);
  if(fc) badges += fileBadge(x, y, w, n, id, fc);
  const cc = !exp && S.ccount && S.ccount.get(id);
  if(cc){ const bx = x + w - (n.status ? 44 : 30), by = y - 8; badges += `<g data-part="cbadge" data-id="${id}"><path d="M${bx} ${by}h${cc > 9 ? 30 : 24}a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4h-${cc > 9 ? 18 : 12}l-6 5v-5h-2a4 4 0 0 1-4-4v-10a4 4 0 0 1 4-4z" fill="var(--k-violet-s)" stroke="var(--canvas)" stroke-width="1.5"/><text x="${bx + (cc > 9 ? 13 : 10)}" y="${by + 13}" font-family='${FONT}' font-size="11" font-weight="700" fill="var(--badge-ink)" text-anchor="middle" pointer-events="none">${cc}</text></g>`; }
  const dimmed = !exp && isDim(id, n);
  const op = dimmed ? (t === "zone" ? ' opacity=".35"' : ' opacity=".14"') : n.status === "rejected" ? ' opacity=".55"' : "";
  if(t === "zone"){
    const zt = textSVG(wrap(n.text, 14, 700, 1e5).slice(0,1), box, 14, 700, `var(--k-${safeCol(c)}-i)`, "l");
    return `<g${op}><rect data-part="zbody" data-id="${id}" x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${F}" fill-opacity=".42" stroke="${St}" stroke-width="1.5" stroke-dasharray="9 6"/>` +
      `<path data-part="zhead" data-id="${id}" d="M${x} ${y+40}V${y+14}Q${x} ${y} ${x+14} ${y}H${x+w-14}Q${x+w} ${y} ${x+w} ${y+14}V${y+40}Z" fill="${F}" fill-opacity=".95"/>${zt}${badges}</g>`;
  }
  return `<g data-part="node" data-id="${id}"${op}>${exp ? "" : `<title>${esc(n.text + (n.details ? "\n\n" + n.details : ""))}</title>`}${s}${chip}${txt}${badges}</g>`;
}
/* стрілка — [лінія з наконечниками, підпис]: підписи малюються окремим шаром (#gL) над блоками */
function edgeSVG(id, e, sel, exp){
  const g = edgeGeom(e); if(!g) return ["", ""];
  const r = edgeSVG0(id, e, sel, exp, g);
  if(!exp && (isDim(e.from, S.nodes.get(e.from)) || isDim(e.to, S.nodes.get(e.to)))) return r.map(h => h.replace('<g data-part="edge"', '<g opacity=".1" data-part="edge"'));
  return r;
}
/* підпис стрілки: на найдовшому відрізку, не ближче 16 px до наконечника; якщо не вміщається вздовж відрізка — збоку від лінії */
function edgeLabelBox(e, g){
  const lines = wrap(e.label, 12.5, 500, 200).slice(0, 3), lw = Math.max(...lines.map(l => mw(l, `500 12.5px ${FONT}`))) + 16, lh = lines.length * 16.5 + 7;
  let [cx, cy] = g.mid; const pts = g.pts || ((e.route || "elbow") === "straight" ? [g.s, g.t] : null);
  if(pts && pts.length > 1){
    const ar = e.arrow || (e.style === "dotted" ? "none" : "end"), n = pts.length; let bl = -Infinity, A = null, B = null;
    for(let i = 1; i < n; i++){
      const a = pts[i-1], b = pts[i], L = Math.hypot(b[0]-a[0], b[1]-a[1]); if(L < 1) continue;
      const ux = (b[0]-a[0])/L, uy = (b[1]-a[1])/L, c0 = i === 1 && ar === "both" ? 16 : 0, c1 = i === n - 1 && ar !== "none" ? 16 : 0, l = L - c0 - c1;
      if(l > bl + .5){ bl = l; A = [a[0] + ux*c0, a[1] + uy*c0]; B = [b[0] - ux*c1, b[1] - uy*c1]; }
    }
    if(A){
      cx = (A[0] + B[0])/2; cy = (A[1] + B[1])/2;
      const hor = Math.abs(B[0]-A[0]) >= Math.abs(B[1]-A[1]);
      if((hor ? lw : lh) > bl - 40){ if(hor) cy -= lh/2 + 6; else cx += lw/2 + 6; }
    }
  }
  return {lines, lw, lh, cx, cy};
}
function edgeSVG0(id, e, sel, exp, g){
  const color = sel && !exp ? "var(--accent)" : (e.color ? `var(--k-${safeCol(e.color)}-s)` : "var(--line)");
  const st = e.style || "solid"; const w = sel && !exp ? 2.4 : 1.7;
  const dash = st === "dashed" ? ` stroke-dasharray="8 6"` : st === "dotted" ? ` stroke-dasharray="1.5 5" stroke-linecap="round"` : "";
  const arrow = (pt, d) => { const L = 10, W = 5.2; const bx = pt[0] - d[0]*L, by = pt[1] - d[1]*L; return `<path d="M${pt[0]} ${pt[1]}L${bx - d[1]*W} ${by + d[0]*W}L${bx + d[1]*W} ${by - d[0]*W}Z" fill="${color}"/>`; };
  const ar = e.arrow || (st === "dotted" ? "none" : "end");
  let heads = ""; if(ar === "end" || ar === "both") heads += arrow(g.t, g.td); if(ar === "both") heads += arrow(g.s, g.sd);
  let lbl = "";
  if(e.label){
    const {lines, lw, lh, cx, cy} = edgeLabelBox(e, g);
    lbl = `<g data-part="edge" data-id="${id}"><rect x="${cx-lw/2}" y="${cy-lh/2}" width="${lw}" height="${lh}" rx="7" fill="var(--surface)" stroke="${sel && !exp ? "var(--accent)" : "var(--border-2)"}" stroke-width="1"/>` +
      `<text font-family='${FONT}' font-size="12.5" font-weight="500" fill="var(--ink-2)" text-anchor="middle" pointer-events="none">${lines.map((l,i) => `<tspan x="${cx}" y="${cy - lh/2 + 16 + i*16.5}">${esc(l)}</tspan>`).join("")}</text></g>`;
  }
  const hit = exp ? "" : `<path d="${g.d}" fill="none" stroke="transparent" stroke-width="16"/>`;
  return [`<g data-part="edge" data-id="${id}">${hit}<path d="${g.d}" fill="none" stroke="${color}" stroke-width="${w}"${dash}/>${heads}</g>`, lbl];
}
const REACT = {up:["👍","Згоден"], q:["❓","Є питання"], down:["👎","Проти"]};
let litZ = {k:null, set:null};
function zoneLit(id){
  if(!litZ.set || litZ.f !== S.filter || litZ.fs !== S.focusSet || litZ.nodes !== S.nodes || litZ.cc !== S.ccount){
    const zs = [...S.nodes].filter(([, z]) => z.type === "zone"), set = new Set();
    if(zs.length) for(const [nid, n] of S.nodes){ if(n.type === "zone" || isDim(nid, n)) continue; const cx = n.x + n.w/2, cy = n.y + n.h/2; for(const [zid, z] of zs) if(cx >= z.x && cx <= z.x + z.w && cy >= z.y && cy <= z.y + z.h) set.add(zid); }
    litZ = {f:S.filter, fs:S.focusSet, nodes:S.nodes, cc:S.ccount, set};
  }
  return litZ.set.has(id);
}
function isDim(id, n){
  if(!n || S.presentDim === false) return false;
  if(n.type === "zone") return S.focusSet || S.filter ? !zoneLit(id) : false; // зона тьмяніє, якщо в ній не лишилося показаних блоків
  if(S.focusSet && !S.focusSet.has(id)) return true;
  const f = S.filter; if(!f) return false;
  if(f.k === "q") return n.type !== "question";
  if(f.k === "who") return n.who !== f.v;
  if(f.k === "st") return (n.status || "") !== f.v;
  if(f.k === "task") return !n.task || n.task.done;
  if(f.k === "cm") return !(S.ccount && S.ccount.get(id));
  return false;
}
const COUNTABLE = new Set(["process","decision","terminal","io","system"]);
/* нумерація (обхід графа) перераховується лише після зміни схеми, аркуша чи перемикача нумерації, а не щокадру */
let numKey = null;
function computeNumbers(){ const p = proj(), k = S.ver + "|" + S.pid + "|" + (S.sheet || "") + "|" + oid(S.nodes) + "|" + oid(S.edges) + "|" + !!(p && p.numbering); if(k === numKey) return; numKey = k; S.nums = p && p.numbering ? numberNodes() : null; }
/* Порядок кроків: обхід углиб — спершу гілка «так» (або перша), до місця злиття гілок; блок злиття чекає, доки пройдено всі гілки, що в нього входять.
   Стрілки назад (цикли) не просувають порядок; стрілки без вістря й пунктирні не враховуються.
   Корені — по одному: спершу термінатори, системи й документи — останніми */
const YES_LBL = /^(так|yes|да|ok)(?!\p{L})/iu;
function numberNodes(){
  const ids = [...S.nodes].filter(([,n]) => COUNTABLE.has(n.type)).map(([id]) => id), set = new Set(ids);
  const out = new Map(ids.map(id => [id, []])), indeg = new Map(ids.map(id => [id, 0]));
  for(const e of S.edges.values()) if(e.style !== "dotted" && (e.arrow || "end") !== "none" && set.has(e.from) && set.has(e.to) && e.from !== e.to){ out.get(e.from).push([e.to, YES_LBL.test(String(e.label || "").trim())]); indeg.set(e.to, indeg.get(e.to) + 1); }
  const pos = id => { const n = S.nodes.get(id); return [n.y, n.x]; };
  const byPos = (a, b) => { const A = pos(a), B = pos(b); return A[0] - B[0] || A[1] - B[1]; };
  // діти в порядку переваги: «так» першою, далі зліва направо
  for(const [id, arr] of out){ arr.sort((a, b) => (b[1] - a[1]) || (S.nodes.get(a[0]).x - S.nodes.get(b[0]).x) || (S.nodes.get(a[0]).y - S.nodes.get(b[0]).y)); out.set(id, arr.map(x => x[0])); }
  const rank = id => { const n = S.nodes.get(id); return n.type === "terminal" ? 0 : n.type === "system" || n.type === "io" ? 2 : 1; };
  const roots = ids.filter(id => indeg.get(id) === 0 || (S.nodes.get(id).type === "terminal" && out.get(id).length)).sort((a, b) => rank(a) - rank(b) || byPos(a, b));
  let byP = null; const rest = () => byP || (byP = ids.slice().sort((a, b) => rank(a) - rank(b) || byPos(a, b)));
  // 1) стрілки назад — ті, що ведуть до блока на поточному шляху обходу
  const back = new Set(), st = new Map(); // 1 — на шляху, 2 — пройдено
  for(const r of [...roots, ...rest()]){
    if(st.has(r)) continue;
    const stack = [[r, 0]]; st.set(r, 1);
    while(stack.length){
      const top = stack[stack.length - 1], kids = out.get(top[0]);
      if(top[1] >= kids.length){ st.set(top[0], 2); stack.pop(); continue; }
      const t = kids[top[1]++], s0 = st.get(t);
      if(s0 === 1) back.add(top[0] + ">" + t); else if(!s0){ st.set(t, 1); stack.push([t, 0]); }
    }
  }
  const need = new Map(ids.map(id => [id, 0]));
  for(const [f, kids] of out) for(const t of kids) if(!back.has(f + ">" + t)) need.set(t, need.get(t) + 1);
  // 2) нумерація: стек, бажана гілка — нагорі; блок злиття — коли пройдено всі його входи
  const nums = new Map(); let k = 0, ri = 0, pi = 0; const stack = [];
  while(nums.size < ids.length){
    if(!stack.length){
      while(ri < roots.length && nums.has(roots[ri])) ri++;
      if(ri < roots.length) stack.push(roots[ri]);
      else { // лишилися блоки, що чекають на злиття, якого не буде (непройдені входи): беремо найвищий за порядком
        const R = rest(); while(nums.has(R[pi])) pi++; stack.push(R[pi]);
      }
    }
    const id = stack.pop(); if(nums.has(id)) continue; nums.set(id, ++k);
    const kids = out.get(id);
    for(let i = kids.length - 1; i >= 0; i--){ const t = kids[i]; if(nums.has(t) || back.has(id + ">" + t)) continue; const n = need.get(t) - 1; need.set(t, n); if(n <= 0) stack.push(t); }
  }
  return nums;
}
function legendSVG(){
  const p = proj(); if(!p || !p.legend || !rolesOf(p).length || !S.nodes.size) return "";
  const b = bbox([...S.nodes.keys()]); if(!b) return "";
  let x = b.x, y = b.y - 52, h = `<text x="${x}" y="${y + 17}" font-family='${FONT}' font-size="12" font-weight="700" fill="var(--muted)" letter-spacing=".06em">РОЛІ</text>`; x += 46;
  for(const r of rolesOf(p)){ const w = mw(r.name, `600 12.5px ${FONT}`) + 22; h += `<rect x="${x}" y="${y}" width="${w}" height="24" rx="12" fill="var(--k-${safeCol(r.color)}-f)" stroke="var(--k-${safeCol(r.color)}-s)"/><text x="${x + w/2}" y="${y + 16.5}" font-family='${FONT}' font-size="12.5" font-weight="600" fill="var(--k-${safeCol(r.color)}-i)" text-anchor="middle">${esc(r.name)}</text>`; x += w + 8; }
  return `<g pointer-events="none">${h}</g>`;
}
function scene(exp){
  const ns = sortedNodes(); let z = "", n = "", e = "", l = "";
  for(const [id, node] of ns){ if(node.type === "zone") z += nodeSVG(id, node, exp); else n += nodeSVG(id, node, exp); }
  for(const [id, ed] of S.edges){ const r = edgeSVG(id, ed, S.selEdge === id, exp); e += r[0]; l += r[1]; }
  n += legendSVG();
  return {z, n, e, l};
}
/* ===================== інкрементальна сцена =====================
   Кожен блок і стрілка — окремий елемент із запам'ятованим SVG. Кадр перебудовує лише те, що змінилося,
   а на великих схемах (понад CULL_MIN блоків) малюється тільки видима область з запасом. */
const CULL_MIN = 250;
const oid = (() => { const w = new WeakMap(); let k = 0; return o => o && typeof o === "object" ? (w.get(o) || (w.set(o, ++k), k)) : 0; })();
const SC = {n:new Map(), e:new Map(), z:new Map(), l:new Map(), last:new Map(), region:null, key:"", scratch:null};
/* розмір полотна кешується (ResizeObserver): читати його з DOM під час панорамування = зайвий перерахунок розкладки */
const VS = {w:0, h:0};
function viewSize(){ if(!VS.w){ const r = svg.getBoundingClientRect(); VS.w = r.width; VS.h = r.height; } return VS; }
if(typeof ResizeObserver !== "undefined") new ResizeObserver(en => { const r = en[0].contentRect; const grow = r.width > VS.w || r.height > VS.h; VS.w = r.width; VS.h = r.height; if(grow && S.pid && S.nodes.size >= CULL_MIN) render(); }).observe(svg);
addEventListener("resize", () => { VS.w = 0; });
function sceneRegion(){
  if(S.nodes.size < CULL_MIN) return null;
  const r = viewSize(), k = S.view.k, w = r.w / k, h = r.h / k, x = -S.view.x / k, y = -S.view.y / k;
  return {x:x - w*.5, y:y - h*.5, w:w*2, h:h*2};
}
/* чи треба перемалювати після зсуву камери: видима частина вийшла за намальовану область */
/* дрібний масштаб на великій схемі: текст однаково не прочитати, тому блоки малюються спрощено (одна фігура) */
const LOD_K = .4;
const lodOn = () => S.nodes.size >= CULL_MIN && S.view.k < LOD_K;
function nodeLite(id, n){
  const c = colorOf(n), F = `var(--k-${safeCol(c)}-f)`, St = `var(--k-${safeCol(c)}-s)`, {x, y, w, h} = n, t = n.type;
  const op = isDim(id, n) ? (t === "zone" ? ' opacity=".35"' : ' opacity=".14"') : "";
  if(t === "zone") return `<g${op}><rect data-part="zbody" data-id="${id}" x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${F}" fill-opacity=".42" stroke="${St}" stroke-width="3" stroke-dasharray="18 12"/><text x="${x + 20}" y="${y + 44}" font-family='${FONT}' font-size="${Math.min(120, Math.max(28, w / 14))}" font-weight="700" fill="var(--k-${safeCol(c)}-i)" pointer-events="none">${esc(firstLine(n.text).slice(0, 40))}</text></g>`;
  const shape = t === "decision" ? `<path d="M${x+w/2} ${y}L${x+w} ${y+h/2}L${x+w/2} ${y+h}L${x} ${y+h/2}Z"` : `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${t === "terminal" ? Math.min(h/2, w/2) : 9}"`;
  return `<g data-part="node" data-id="${id}"${op}>${shape} fill="${t === "text" ? "transparent" : F}" stroke="${St}" stroke-width="3"/></g>`;
}
function sceneStale(){
  if(!!SC.lod !== lodOn()) return true;
  if(!SC.region){ return S.nodes.size >= CULL_MIN; }
  const r = viewSize(), k = S.view.k, w = r.w / k, h = r.h / k, x = -S.view.x / k, y = -S.view.y / k, R = SC.region;
  return x - w*.08 < R.x || y - h*.08 < R.y || x + w*1.08 > R.x + R.w || y + h*1.08 > R.y + R.h || R.w > w * 4;
}
const hitR = (a, R) => !R || !(a.x + a.w < R.x || a.x > R.x + R.w || a.y + a.h < R.y || a.y > R.y + R.h);
function patchLayer(g, cache, items, scratch){
  // items: [[key, html]] у потрібному порядку. Незмінні елементи лишаються на місці (scratch — контейнер для розбору HTML поза SVG)
  const fresh = [];
  for(const it of items){ const c = cache.get(it[0]); if(!c || c.html !== it[1]) fresh.push(it); }
  if(fresh.length > items.length * .5 || !g.firstChild){
    g.innerHTML = items.map(it => it[1]).join("");
    cache.clear(); let el = g.firstElementChild;
    for(const it of items){ if(!el) break; cache.set(it[0], {html:it[1], el}); el = el.nextElementSibling; }
    return;
  }
  if(fresh.length){
    const box = scratch || SC.scratch || (SC.scratch = document.createElementNS("http://www.w3.org/2000/svg", "g"));
    box.innerHTML = fresh.map(it => it[1]).join("");
    const els = [...box.children];
    // змінений елемент стає на місце старого: інакше старий лишився б у шарі, а всі наступні вузли довелося б переставляти
    fresh.forEach((it, i) => { const old = cache.get(it[0]); if(old && old.el && els[i] && old.el.parentNode === g) old.el.replaceWith(els[i]); cache.set(it[0], {html:it[1], el:els[i]}); });
  }
  const want = new Set();
  let cur = g.firstChild;
  for(const it of items){
    const c = cache.get(it[0]); if(!c || !c.el) continue; want.add(it[0]);
    if(c.el === cur) cur = cur.nextSibling; else g.insertBefore(c.el, cur);
  }
  while(cur){ const nx = cur.nextSibling; g.removeChild(cur); cur = nx; }
  for(const k of [...cache.keys()]) if(!want.has(k)) cache.delete(k);
}
const htmlMemo = {n:new Map(), e:new Map()};
const ROLESK = new WeakMap(); // ролі проєкту як рядок — один раз на об'єкт проєкту
function rolesKey(p){ let v = ROLESK.get(p); if(v === undefined){ v = JSON.stringify(rolesOf(p)); ROLESK.set(p, v); } return v; }
function renderScene(){
  const p = proj(), R = sceneRegion(), lod = lodOn();
  const key = [S.pid, S.sheet || "", lod ? "lod" : "", p ? rolesKey(p) : "", S.filter ? JSON.stringify(S.filter) : "", oid(S.focusSet), S.presentDim, S.projects.size, S.nums ? 1 : 0].join("|");
  if(key !== SC.key){ htmlMemo.n.clear(); htmlMemo.e.clear(); SC.key = key; }
  // які блоки змінили геометрію з минулого кадру: стрілки поруч із ними маршрутизуються заново
  // під час перетягування нерухомі блоки — єдині перешкоди (див. obstacleGrid), тож заново маршрутизуються лише стрілки
  // самих рухомих блоків: їх ловить зміна кінців (m.a / m.b), а близькість до зміщених блоків не перевіряється
  const dirty = []; let allDirty = false;
  const now = new Map(), D0 = S.drag, moving = D0 && D0.kind === "move" && D0.pos;
  const chg = [];
  for(const id of S.nodes.keys()){ const r = P(id); now.set(id, r); if(moving) continue; const o = SC.last.get(id); if(o !== r){ if(o) dirty.push(o); dirty.push(r); chg.push([id, o, r]); } }
  if(!moving){ if(now.size === SC.last.size && !chg.some(c => !c[1])) obsTouch(SC.ver, chg); SC.ver = S.ver; } // див. obsTouch
  if(!moving) for(const [id, o] of SC.last) if(!now.has(id)) dirty.push(o);
  if(dirty.length > 400) allDirty = true;
  if(!moving) SC.last = now; // під час перетягування лишається стан до нього: після відпускання застарілими стануть і стрілки біля старих місць
  const zs = [], ns = [], es = [], ls = [];
  // блоки, що їх перетягують, не перемальовуються: лишається готовий елемент зі зсувом transform (без розбору SVG щокадру)
  const shift = [], ILM = inLinks();
  for(const [id, n] of sortedNodes()){
    if(!hitR(n, R)) continue;
    const rx = S.rcount && S.rcount.get(id);
    const dk = (S.ccount && S.ccount.get(id) || 0) + "|" + (S.fcount && S.fcount.get(id) || 0) + "|" + (rx ? JSON.stringify(rx) : "") + "|" + (S.nums && S.nums.get(id) || "") + (n.link ? "|" + (linkBadge(n) || {}).full : "") + (ILM.has(id) ? "|" + inLinkLabel(id) : "");
    let m = htmlMemo.n.get(id); const src = S.nodes.get(id);
    if(moving && D0.orig[id] && m && m.r !== n && m.dk === dk && m.src === src && m.r.w === n.w && m.r.h === n.h && m.lod === lod) shift.push([id, n.x - m.r.x, n.y - m.r.y, n.type === "zone"]);
    else if(!m || m.r !== n || m.dk !== dk){ m = {r:n, dk, src, lod, html:lod ? nodeLite(id, n) : nodeSVG(id, n, false)}; htmlMemo.n.set(id, m); }
    (n.type === "zone" ? zs : ns).push([id, m.html]);
  }
  const lg = lod ? "" : legendSVG(); if(lg) ns.push(["__legend", lg]);
  const D = S.drag;
  for(const [id, e] of S.edges){
    const a = now.get(e.from), b = now.get(e.to); if(!a || !b) continue;
    // область стрілки: кінці + проміжні точки й ручний вигин (шлях може йти далеко за межі блоків)
    let x1 = Math.min(a.x, b.x), y1 = Math.min(a.y, b.y), x2 = Math.max(a.x + a.w, b.x + b.w), y2 = Math.max(a.y + a.h, b.y + b.h);
    const wpl = D && D.kind === "wpmove" && D.e === e ? D.arr : e.wp;
    if(Array.isArray(wpl)) for(const p0 of wpl){ x1 = Math.min(x1, p0[0]); x2 = Math.max(x2, p0[0]); y1 = Math.min(y1, p0[1]); y2 = Math.max(y2, p0[1]); }
    if(typeof e.mx === "number"){ x1 = Math.min(x1, e.mx); x2 = Math.max(x2, e.mx); }
    if(typeof e.my === "number"){ y1 = Math.min(y1, e.my); y2 = Math.max(y2, e.my); }
    const reg = {x:x1 - OBS_PAD, y:y1 - OBS_PAD, w:x2 - x1 + OBS_PAD*2, h:y2 - y1 + OBS_PAD*2};
    if(R && !hitR(reg, R)) continue;
    const sel = S.selEdge === id, live = D && D.e === e && (D.kind === "wpmove" || D.kind === "bend");
    let m = htmlMemo.e.get(id);
    const stale = !m || live || m.live || m.e !== e || m.a !== a || m.b !== b || m.sel !== sel || allDirty || dirty.some(d => hitR(d, reg));
    if(stale){ const r = lod ? [edgeLite(id, e), ""] : edgeSVG(id, e, sel, false); m = {e, a, b, sel, live, html:r[0], lbl:r[1]}; htmlMemo.e.set(id, m); }
    if(m.html) es.push([id, m.html]); if(m.lbl) ls.push([id, m.lbl]);
  }
  for(const [k, memo] of [["n", htmlMemo.n], ["e", htmlMemo.e]]){ const src = k === "n" ? S.nodes : S.edges; if(memo.size > src.size * 2 + 50) for(const id of [...memo.keys()]) if(!src.has(id)) memo.delete(id); }
  patchLayer(gZ, SC.z, zs); patchLayer(gN, SC.n, ns); patchLayer(gE, SC.e, es); patchLayer(gL, SC.l, ls);
  const was = SC.shifted || new Set(); SC.shifted = new Set();
  for(const [id, dx, dy, z] of shift){ const c = (z ? SC.z : SC.n).get(id); if(c && c.el){ c.el.setAttribute("transform", `translate(${dx} ${dy})`); SC.shifted.add(c.el); } }
  for(const el of was) if(!SC.shifted.has(el)) el.removeAttribute("transform");
  SC.region = R; SC.lod = lod;
}
function edgeLite(id, e){
  const g = edgeGeom(e); if(!g) return "";
  return `<path d="${g.d}" fill="none" stroke="${e.color ? `var(--k-${safeCol(e.color)}-s)` : "var(--line)"}" stroke-width="3"${e.style === "dashed" || e.style === "dotted" ? ' stroke-dasharray="10 8"' : ""} pointer-events="none"/>`;
}
function applyView(){
  vp.setAttribute("transform", `translate(${S.view.x},${S.view.y}) scale(${S.view.k})`);
  const pat = document.getElementById("dots"); let g = 24 * S.view.k; while(g < 12) g *= 2;
  pat.setAttribute("width", g); pat.setAttribute("height", g);
  pat.setAttribute("x", S.view.x % g); pat.setAttribute("y", S.view.y % g);
  const zv = document.getElementById("zoomv"); if(zv){ const t = Math.round(S.view.k * 100) + "%"; if(zv.textContent !== t){ zv.textContent = t; zv.setAttribute("aria-label", "Масштаб " + t); } }
}
let raf = 0;
function render(){ if(!raf) raf = requestAnimationFrame(() => { raf = 0; renderNow(); }); }
/* замір тривалості кадрів (для бенчмарка й діагностики): S.perf.render / S.perf.view — останні 300 значень у мс */
S.perf = {render:[], view:[]};
const perfMark = (k, t0) => { const a = S.perf[k]; a.push(performance.now() - t0); if(a.length > 300) a.splice(0, a.length - 300); };
S.frame = 0;
function renderNow(){ const t0 = performance.now(); S.frame++; renderNow0(); perfMark("render", t0); }
function renderNow0(){
  if(!S.pid) return;
  applyView();
  recountComments(); recountReactions(); computeNumbers();
  const st = (proj() && proj().style) || "classic"; svg.setAttribute("class", (svg.getAttribute("class") || "").replace(/\bst-\w+/g, "").trim() + " st-" + st);
  renderScene();
  renderOverlay(); placeEditor(); drawMini(); placeToolbar(); validateTick(); publishView(); warmP(); if(S.filter || BAN.has("filter")) dimBanner();
  const em = document.getElementById("cvEmpty");
  if(S.projLoaded && S.pid && !S.projects.has(S.pid)) return;
  if(S.loaded.n && S.loaded.e && S.nodes.size === 0){
    em.hidden = false;
    em.firstElementChild.innerHTML = S.ro ? `<strong>Полотно порожнє</strong>У цьому проєкті ще немає блоків.` :
      window.matchMedia?.("(pointer: coarse)")?.matches ?
      `<strong>Додайте перший блок</strong>Торкніться фігури внизу або перетягніть її на полотно.` :
      `<strong>Порожнє полотно</strong>Перетягніть фігуру з панелі фігур, двічі клікніть по полотну або натисніть <span class="kbd">1</span>–<span class="kbd">9</span>.`;
  } else if(!(S.loaded.n && S.loaded.e)){
    em.hidden = false; em.firstElementChild.innerHTML = `<strong>Відкриваю схему…</strong>`;
  } else em.hidden = true;
}
function renderOverlay(){
  const k = S.view.k, u = 1 / k; let o = "";
  const accent = "var(--accent)";
  if(S.sel.size === 1){ const n = P([...S.sel][0]); if(n) o += `<rect x="${n.x - 4*u}" y="${n.y - 4*u}" width="${n.w + 8*u}" height="${n.h + 8*u}" rx="${8*u}" fill="none" stroke="${accent}" stroke-width="${1.6*u}" pointer-events="none"/>`; }
  else if(S.sel.size > 1){
    // багато виділених: один контур-шлях лише для видимих блоків, а не окремий елемент на кожен
    const r = viewSize(), R = {x:-S.view.x*u - 20*u, y:-S.view.y*u - 20*u, w:(r.w + 40)*u, h:(r.h + 40)*u}, f = v => +v.toFixed(1); let d = "";
    for(const id of S.sel){ const n = P(id); if(!n || !hitR(n, R)) continue; d += `M${f(n.x - 4*u)} ${f(n.y - 4*u)}h${f(n.w + 8*u)}v${f(n.h + 8*u)}h${f(-(n.w + 8*u))}z`; }
    if(d) o += `<path d="${d}" fill="none" stroke="${accent}" stroke-width="${1.6*u}" stroke-linejoin="round" pointer-events="none"/>`;
  }
  for(const gb of groupBoxes()) o += `<rect x="${gb.x - 12*u}" y="${gb.y - 12*u}" width="${gb.w + 24*u}" height="${gb.h + 24*u}" rx="${10*u}" fill="none" stroke="var(--k-violet-s)" stroke-width="${1.3*u}" stroke-dasharray="${2*u} ${4*u}" pointer-events="none"/>`;
  if(S.sel.size > 1){ const b = bbox(S.sel); if(b) o += `<rect x="${b.x - 10*u}" y="${b.y - 10*u}" width="${b.w + 20*u}" height="${b.h + 20*u}" fill="none" stroke="${accent}" stroke-width="${u}" stroke-dasharray="${4*u} ${4*u}" pointer-events="none"/>`; }
  const D = S.drag;
  if(!S.ro && S.sel.size === 1 && !S.editing && !(D && (D.kind === "move" || D.kind === "marquee") && D.moved)){
    const id = [...S.sel][0], n = P(id);
    if(n && !n.locked){
      const hs = 10*u;
      for(const [dir, hx, hy] of [["se", n.x+n.w, n.y+n.h], ["e", n.x+n.w, n.y+n.h/2], ["s", n.x+n.w/2, n.y+n.h]]){
        if(n.type !== "zone" && dir === "e") continue;
        o += `<rect data-part="rs" data-dir="${dir}" data-id="${id}" x="${hx - hs/2}" y="${hy - hs/2}" width="${hs}" height="${hs}" rx="${2.5*u}" fill="var(--surface)" stroke="${accent}" stroke-width="${1.5*u}"/>`;
      }
    }
  }
  const qaId = HOVER_NONE ? (S.sel.size === 1 ? [...S.sel][0] : null) : S.hover;
  if(!S.ro && qaId && !S.editing && !(D && D.moved)){
    const n = P(qaId);
    if(n && n.type !== "zone"){
      // дотиковий екран: «+» далі від блока, з більшою невидимою зоною дотику (r 22 px) і не за краєм видимого полотна
      const off = (HOVER_NONE ? 30 : 22)*u, sel = S.sel.has(qaId), vs = HOVER_NONE && viewSize(), m = 24*u;
      const vx1 = vs ? -S.view.x/S.view.k + m : -Infinity, vy1 = vs ? -S.view.y/S.view.k + m : -Infinity, vx2 = vs ? (vs.w - S.view.x)/S.view.k - m : Infinity, vy2 = vs ? (vs.h - S.view.y)/S.view.k - m : Infinity;
      for(let [dir, cx, cy] of [["top", n.x+n.w/2, n.y-off], ["right", n.x+n.w+off, n.y+n.h/2], ["bottom", n.x+n.w/2, n.y+n.h+off], ["left", n.x-off, n.y+n.h/2]]){
        const hot = S.hoverQa === qaId + ":" + dir;
        if(vs){ cx = clamp(cx, vx1, Math.max(vx1, vx2)); cy = clamp(cy, vy1, Math.max(vy1, vy2)); }
        o += `<g data-part="qa" data-dir="${dir}" data-id="${qaId}" opacity="${hot ? 1 : sel ? .9 : .6}">${HOVER_NONE ? `<circle cx="${cx}" cy="${cy}" r="${22*u}" fill="transparent"/>` : ""}<circle cx="${cx}" cy="${cy}" r="${(hot ? 12 : 9.5)*u}" fill="${hot ? accent : "var(--surface)"}" stroke="${accent}" stroke-width="${1.4*u}"/><path d="M${cx-4*u} ${cy}H${cx+4*u}M${cx} ${cy-4*u}V${cy+4*u}" stroke="${hot ? "var(--accent-ink)" : accent}" stroke-width="${1.8*u}" stroke-linecap="round"/></g>`;
      }
    }
  }
  if(!S.ro && S.selEdge && S.edges.has(S.selEdge) && !(D && D.kind === "reconnect")){
    const g = edgeGeom(S.edges.get(S.selEdge));
    if(g) o += wpHandlesSVG(S.selEdge, g, u);
    if(g && g.bend && !(S.allEdges.get(S.selEdge) || {}).wp) o += `<g data-part="bend" data-id="${S.selEdge}" data-dir="${g.bend.axis}"><circle cx="${g.bend.pos[0]}" cy="${g.bend.pos[1]}" r="${7*u}" fill="${accent}" stroke="var(--surface)" stroke-width="${2*u}"/><path d="M${g.bend.pos[0] - (g.bend.axis === "x" ? 3 : 0)*u} ${g.bend.pos[1] - (g.bend.axis === "y" ? 3 : 0)*u}l${(g.bend.axis === "x" ? 6 : 0)*u} ${(g.bend.axis === "y" ? 6 : 0)*u}" stroke="var(--accent-ink)" stroke-width="${1.6*u}"/></g>`;
    if(g) for(const [end, p] of [["from", g.s], ["to", g.t]]) o += `<circle data-part="eend" data-end="${end}" data-id="${S.selEdge}" cx="${p[0]}" cy="${p[1]}" r="${6*u}" fill="var(--surface)" stroke="${accent}" stroke-width="${2*u}"/>`;
  }
  if(D && (D.kind === "qa" || D.kind === "reconnect") && D.cur && D.moved){
    const tgt = nodeAt(D.cur[0], D.cur[1], new Set([D.id]));
    if(tgt){ o += attachOverlay(tgt, D.cur, u); const t = P(tgt); o += `<rect x="${t.x - 5*u}" y="${t.y - 5*u}" width="${t.w + 10*u}" height="${t.h + 10*u}" rx="${9*u}" fill="var(--accent-soft)" stroke="${accent}" stroke-width="${2*u}" pointer-events="none"/>`; }
    if(D.kind === "qa"){ const a = P(D.id); const sp = sidePt(a, D.dir); o += `<path d="M${sp[0]} ${sp[1]}L${D.cur[0]} ${D.cur[1]}" stroke="${accent}" stroke-width="${2*u}" stroke-dasharray="${6*u} ${5*u}" fill="none" pointer-events="none"/>`; }
    else { const e = S.edges.get(D.id); if(e){ const fake = {...e}; const pt = {x:D.cur[0], y:D.cur[1], w:0, h:0, pt:[D.cur[0], D.cur[1], 0, 0]}; const g = edgeGeom(fake, D.end === "from" ? {from:pt} : {to:pt}); if(g) o += `<path d="${g.d}" stroke="${accent}" stroke-width="${2*u}" stroke-dasharray="${6*u} ${5*u}" fill="none" pointer-events="none"/>`; } }
  }
  if(D && D.kind === "marquee" && D.moved){
    const x = Math.min(D.wx, D.cx), y = Math.min(D.wy, D.cy), w = Math.abs(D.cx - D.wx), h = Math.abs(D.cy - D.wy);
    o += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="var(--accent-soft)" stroke="${accent}" stroke-width="${u}" pointer-events="none"/>`;
  }
  o += diffOverlay(u);
  if(S.presentId){ const n = P(S.presentId); if(n) o += `<rect x="${n.x - 8*u}" y="${n.y - 8*u}" width="${n.w + 16*u}" height="${n.h + 16*u}" rx="${12*u}" fill="none" stroke="var(--accent)" stroke-width="${3.5*u}" pointer-events="none"/>`; }
  o += validateOverlay(u) + dropOverlay(u);
  for(const gl of S.guides) o += `<path d="M${gl[0]} ${gl[1]}L${gl[2]} ${gl[3]}" stroke="var(--k-red-s)" stroke-width="${u}" pointer-events="none"/>`;
  for(const p of S.peers){
    if(p.sameTab || !p.presence || (p.presence.sh || "") !== (S.sheet || "")) continue;
    if(p.presence.agent && Array.isArray(p.presence.hl)){
      const pr = S.prof[p.by] || {}, colr = esc(pr.color || "#7c3aed"), lab = "🤖 " + (pr.name || p.presence.name || "Агент") + " " + (p.presence.verb || "змінює"), lw = (mw(lab, `600 11px ${FONT}`) + 14)*u;
      p.presence.hl.forEach((id, i) => { const n = typeof id === "string" && P(id); if(!n) return;
        o += `<g pointer-events="none" class="agent-hl"><rect x="${n.x - 6*u}" y="${n.y - 6*u}" width="${n.w + 12*u}" height="${n.h + 12*u}" rx="${10*u}" fill="${colr}" fill-opacity=".06" stroke="${colr}" stroke-width="${2.5*u}" stroke-dasharray="${7*u} ${4*u}"/>${i === 0 ? `<rect x="${n.x - 6*u}" y="${n.y - 28*u}" width="${lw}" height="${19*u}" rx="${5*u}" fill="${colr}"/><text x="${n.x + 1*u}" y="${n.y - 14.5*u}" font-family='${FONT}' font-size="${11*u}" font-weight="600" fill="#fff">${esc(lab)}</text>` : ""}</g>`; });
    }
    const ed = typeof p.presence.editing === "string" && P(p.presence.editing);
    if(ed){ const pr = S.prof[p.by] || {}, colr = esc(pr.color || "#7055d6"), lab = (pr.name || "Учасник") + " редагує"; const lw = (mw(lab, `600 11px ${FONT}`) + 12)*u;
      o += `<g pointer-events="none"><rect x="${ed.x - 5*u}" y="${ed.y - 5*u}" width="${ed.w + 10*u}" height="${ed.h + 10*u}" rx="${9*u}" fill="none" stroke="${colr}" stroke-width="${2.5*u}" stroke-dasharray="${6*u} ${4*u}"/><rect x="${ed.x - 5*u}" y="${ed.y - 25*u}" width="${lw}" height="${18*u}" rx="${5*u}" fill="${colr}"/><text x="${ed.x + 1*u}" y="${ed.y - 12.5*u}" font-family='${FONT}' font-size="${11*u}" font-weight="600" fill="#fff">${esc(lab)}</text></g>`; }
    if(typeof p.presence.x !== "number" || typeof p.presence.y !== "number" || !isFinite(p.presence.x) || !isFinite(p.presence.y)) continue;
    const pr = S.prof[p.by] || {}; const col = pr.color || "#7055d6"; const name = (p.presence.agent ? "🤖 " : "") + (pr.name || p.presence.name || "Учасник");
    const x = p.presence.x, y = p.presence.y;
    o += `<g pointer-events="none" transform="translate(${x} ${y}) scale(${u})"><path d="M0 0L0 16L4.5 12L8 19L10.5 18L7 11L13 11Z" fill="${esc(col)}" stroke="#fff" stroke-width="1.2"/><rect x="12" y="16" width="${mw(name, `600 11px ${FONT}`) + 12}" height="18" rx="5" fill="${esc(col)}"/><text x="18" y="28.5" font-family='${FONT}' font-size="11" font-weight="600" fill="#fff">${esc(name)}</text></g>`;
  }
  gO.innerHTML = o;
}

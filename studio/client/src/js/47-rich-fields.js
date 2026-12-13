/* ===================== форматування тексту, поля даних, таблиця процесу ===================== */
function rtApply(ta, kind){
  const v = ta.value; let a = ta.selectionStart, b = ta.selectionEnd, out, sa, sb;
  if(kind === "ul"){
    const ls = v.lastIndexOf("\n", a - 1) + 1, le0 = v.indexOf("\n", b), le = le0 < 0 ? v.length : le0;
    const lines = v.slice(ls, le).split("\n"), all = lines.every(l => /^\s*[-•]\s/.test(l));
    const nl = lines.map(l => all ? l.replace(/^(\s*)[-•]\s/, "$1") : (/^\s*[-•]\s/.test(l) ? l : "- " + l)).join("\n");
    out = v.slice(0, ls) + nl + v.slice(le); sa = ls; sb = ls + nl.length;
  } else {
    const sel = v.slice(a, b) || (kind === "a" ? "текст" : "текст"), tag = kind === "b" ? "**" : kind === "i" ? "_" : "";
    if(kind === "a"){ const ins = `[${sel}](https://)`; out = v.slice(0, a) + ins + v.slice(b); sa = a + sel.length + 3; sb = sa + 8; }
    else { const wrapped = v.slice(a, b).startsWith(tag) && v.slice(a, b).endsWith(tag) && b - a > tag.length * 2; const ins = wrapped ? sel.slice(tag.length, -tag.length) : tag + sel + tag; out = v.slice(0, a) + ins + v.slice(b); sa = a; sb = a + ins.length; }
  }
  ta.value = out; ta.setSelectionRange(sa, sb); ta.dispatchEvent(new Event("input", {bubbles:true})); ta.focus();
}
function bindRichBar(scope){
  $$("[data-rt]", scope).forEach(b => {
    b.addEventListener("mousedown", ev => ev.preventDefault());
    b.addEventListener("click", () => { const ta = $("#iText", scope); if(ta && !ta.disabled) rtApply(ta, b.dataset.rt); });
  });
}
function linksRowHTML(text){
  const ls = extractLinks(text); if(!ls.length) return "";
  return `<div class="links-row">${ls.map(l => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}">${esc(l.label)}</a>`).join("")}</div>`;
}
/* ---- поля даних на блоці ---- */
/* стандартні поля даних (інші ключі fields, записані агентами, — volume, kpi… — зберігаються, але не редагуються тут) */
const FIELD_DEFS = [
  {k:"system", label:"Система", ph:"1С, WMS…", max:60, pill:v => v},
  {k:"doc", label:"Документ 1С", ph:"Замовлення", max:80, pill:v => "📄 " + v},
  {k:"sla", label:"SLA / строк", ph:"4 год", max:30, pill:v => "⏱ " + v},
  {k:"cost", label:"Вартість, ₴", num:true, pill:v => Number(v).toLocaleString("uk-UA") + " ₴"}
];
/* mixed (кілька блоків): ключі, значення яких у вибраних блоків різні — поле порожнє з підказкою «Різні» */
function fieldsHTML(n, dis, mixed){
  const f = n.fields || {};
  const one = d => { const v = f[d.k], ph = mixed && mixed.has(d.k) ? "Різні" : d.ph;
    return `<div><label class="lbl" for="iF${d.k}">${d.label}</label><input class="fld" id="iF${d.k}" data-fld="${d.k}"${d.num ? ' type="number" min="0" step="any"' : ""} value="${d.num ? (v != null ? esc(v) : "") : esc(v || "")}"${ph ? ` placeholder="${ph}"` : ""}${d.max ? ` maxlength="${d.max}"` : ""}${dis}></div>`; };
  let rows = ""; for(let i = 0; i < FIELD_DEFS.length; i += 2) rows += `<div class="two">${FIELD_DEFS.slice(i, i + 2).map(one).join("")}</div>`;
  return `<div class="sec"><div class="lbl">Дані процесу</div>${rows}</div>`;
}
const fieldVal = (k, v) => { v = String(v).trim(); return v === "" ? "" : FIELD_DEFS.some(d => d.k === k && d.num) ? Math.max(0, +v || 0) : v; };
function bindFields(id){
  $$("[data-fld]", insp).forEach(el => el.addEventListener("change", () => {
    const cur = S.nodes.get(id); if(!cur || S.ro) return;
    // змінюємо лише це поле: інші ключі (зокрема записані агентами — volume, kpi…) лишаються
    const k = el.dataset.fld, v = fieldVal(k, el.value); const f = {...(cur.fields || {})}; if(v === "") delete f[k]; else f[k] = v;
    const d = {...cur}; if(Object.keys(f).length) d.fields = f; else delete d.fields;
    commit([{k:"n", id, data:d}]);
  }));
}
function fieldPills(x, y, n, id){
  const f = n.fields; if(!f) return "";
  const parts = FIELD_DEFS.filter(d => d.num ? f[d.k] != null && f[d.k] !== "" : f[d.k]).map(d => d.pill(f[d.k]));
  if(!parts.length) return "";
  let px = x + (S.nums && S.nums.get(id) ? 26 : 4), o = "";
  for(const t0 of parts){
    const t = cut(t0, 24) !== t0 ? cut(t0, 23) + "…" : t0, w = mw(t, `600 10.5px ${FONT}`) + 12;
    if(px + w > x + n.w + 60) break;
    o += `<g pointer-events="none"><rect x="${px}" y="${y - 20}" width="${w}" height="16" rx="8" fill="var(--surface)" stroke="var(--border-2)"/><text x="${px + w / 2}" y="${y - 8.6}" font-family='${FONT}' font-size="10.5" font-weight="600" fill="var(--ink-2)" text-anchor="middle">${esc(t)}</text></g>`;
    px += w + 4;
  }
  return o;
}
/* ---- таблиця процесу ---- */
const TABLE_TYPES = new Set(["process", "decision", "terminal", "io", "system", "question"]);
function processRows(){
  const order = numberNodes(); const ids = [...S.nodes].filter(([, n]) => TABLE_TYPES.has(n.type)).map(([id]) => id);
  ids.sort((a, b) => (order.get(a) || 1e6) - (order.get(b) || 1e6) || (S.nodes.get(a).y - S.nodes.get(b).y) || (S.nodes.get(a).x - S.nodes.get(b).x));
  const outs = new Map(); for(const e of S.edges.values()){ if(!outs.has(e.from)) outs.set(e.from, []); outs.get(e.from).push(e); }
  const num = new Map(ids.map((id, i) => [id, i + 1]));
  return ids.map(id => {
    const n = S.nodes.get(id), f = n.fields || {};
    const next = (outs.get(id) || []).map(e => (e.label ? e.label + ": " : "") + "№" + (num.get(e.to) || "?")).join("; ");
    return {id, no:num.get(id), text:plainText(n.text), type:SHAPES[n.type].label, who:n.who || "", status:STATUS[n.status || ""] === "Без статусу" ? "" : STATUS[n.status || ""], system:f.system || "", doc:f.doc || "", sla:f.sla || "", cost:f.cost != null && f.cost !== "" ? +f.cost : null, next};
  });
}
function plainText(t){ t = String(t || ""); if(t.length > 6000) return t; return t.replace(/\*\*([^*\n]{1,200})\*\*/g, "$1").replace(/(^|\s)_([^_\n]{1,200})_/g, "$1$2").replace(/\[([^\[\]\n]{1,200})\]\([^)\s]{1,500}\)/g, "$1").replace(/^[ \t]{0,8}[-•]\s+/gm, "• "); }
const TABLE_COLS = [["no", "№"], ["text", "Крок"], ["type", "Тип"], ["who", "Відповідальний"], ["status", "Статус"], ["system", "Система"], ["doc", "Документ 1С"], ["sla", "SLA"], ["cost", "Вартість, ₴"], ["next", "Далі"]];
const cleanCtl = v => String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
function tableCSV(rows){
  const q = v => { v = v == null ? "" : cleanCtl(v).replace(/[\r\n]+/g, " "); if(/^[=+\-@\t]/.test(v)) v = "'" + v; return /[;"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  return "\ufeffsep=;\r\n" + [TABLE_COLS.map(c => q(c[1])).join(";"), ...rows.map(r => TABLE_COLS.map(c => q(r[c[0]])).join(";"))].join("\r\n");
}
function openProcessTable(){
  const rows = processRows(), total = rows.reduce((s, r) => s + (r.cost || 0), 0);
  openModal(`<div class="dlg wide" role="dialog" aria-label="Таблиця процесу" style="width:min(1100px,100%)"><div class="dlg-h"><h2>Таблиця процесу</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Усі кроки поточного аркуша з відповідальними, системами, документами 1С, строками й вартістю. Клік по рядку показує блок на схемі. ${rows.length ? "" : "Схема порожня."}</p>
    <div class="tbl-wrap" style="max-height:52vh"><table class="tbl"><thead><tr>${TABLE_COLS.map(c => `<th>${c[1]}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr data-go="${esc(r.id)}" style="cursor:pointer">${TABLE_COLS.map(c => `<td>${esc(c[0] === "cost" && r.cost != null ? r.cost.toLocaleString("uk-UA") : r[c[0]] == null ? "" : r[c[0]])}</td>`).join("")}</tr>`).join("")}</tbody>
    ${total ? `<tfoot><tr><td colspan="8" style="text-align:right;font-weight:600">Разом</td><td style="font-weight:700">${total.toLocaleString("uk-UA")}</td><td></td></tr></tfoot>` : ""}</table></div></div>
    <div class="dlg-f"><button class="btn" data-close>Закрити</button><button class="btn primary" id="ptCsv">${ic("download", "sm")}Завантажити CSV (Excel)</button></div></div>`, m => {
    $$("tr[data-go]", m).forEach(tr => tr.addEventListener("click", () => { closeModal(); selectOnly([tr.dataset.go]); centerOn(tr.dataset.go); }));
    $("#ptCsv", m).addEventListener("click", () => saveFile(fname("csv"), tableCSV(rows)));
  });
}

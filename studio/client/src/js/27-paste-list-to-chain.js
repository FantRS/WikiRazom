/* ===================== paste list → chain ===================== */
function parseList(text){
  return String(text || "").split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•–—▪►]|\d+[.)]|[a-zа-яіїє][.)])\s+/i, "").trim()).filter(Boolean).slice(0, 60);
}
function createChain(lines, at){
  if(S.ro || !lines.length) return;
  let cx, cy; if(at){ [cx, cy] = at; } else { const r = svg.getBoundingClientRect(); [cx, cy] = toWorld(r.left + r.width/2, r.top + 120); }
  const ops = [], ids = []; let y = cy;
  lines.forEach((t, i) => {
    const type = /\?\s*$/.test(t) ? "decision" : (i === 0 && lines.length > 2 && /^(старт|початок|start)/i.test(t)) || (i === lines.length - 1 && /^(кінець|готово|завершення|end)/i.test(t)) ? "terminal" : "process";
    const id = uid("n"); const n = makeNode(type, cx, y + SHAPES[type].h/2, {text:t}); n.y = snapV(y);
    n.h = Math.max(n.h, fitH(n)); ids.push(id); ops.push({k:"n", id, data:n}); y += n.h + 56;
  });
  for(let i = 1; i < ids.length; i++) ops.push({k:"e", id:uid("e"), data:makeEdge(ids[i-1], ids[i], {label:ops[i-1].data.type === "decision" ? "так" : "", fromSide:"bottom", toSide:"top"})});
  commit(ops); selectOnly(ids); toast(plural(ids.length, "крок додано", "кроки додано", "кроків додано") + ". Ctrl+Z — скасувати");
}
function pasteListDialog(at){
  if(S.ro) return;
  openModal(`<div class="dlg" role="dialog" aria-label="Вставити список"><div class="dlg-h"><h2>Вставити список кроків</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">Кожен рядок стане окремим кроком, і кроки з'єднаються стрілками. Маркери «-», «•», «1.» приберуться самі. Рядок зі знаком «?» у кінці стане рішенням.</p><textarea class="fld" id="plT" rows="9" placeholder="Менеджер створює замовлення&#10;Платформа рахує потребу&#10;Є надлишок на 120?&#10;Формується переміщення"></textarea></div>
    <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="plGo">Створити кроки</button></div></div>`, m => {
    const t = $("#plT", m); t.focus();
    $("#plGo", m).addEventListener("click", () => { const lines = parseList(t.value); closeModal(); createChain(lines, at); });
  });
}
const CLIP_TYPE = "application/x-studio-blocks";
/* блоки з буфера іншої вкладки — недовірені дані: чистимо блоки, відкидаємо стрілки без обох кінців */
function clipFromData(raw){
  let d; try{ d = JSON.parse(raw); }catch(e){ return null; }
  if(!isPlain(d) || !isPlain(d.nodes)) return null;
  const nodes = {}; for(const [id, n] of Object.entries(d.nodes).slice(0, 2000)) if(isPlain(n)) nodes[id] = cleanNode(n);
  if(!Object.keys(nodes).length) return null;
  const edges = {}; let ne = 0; if(isPlain(d.edges)) for(const [id, e] of Object.entries(d.edges)) if(isPlain(e) && Object.hasOwn(nodes, e.from) && Object.hasOwn(nodes, e.to) && ne++ < 4000) edges[id] = cleanEdge(e); // стрілок теж не безліч
  return {mark:typeof d.mark === "string" ? d.mark : "x", nodes, edges};
}
function onCopyCut(ev, cut){
  if($("#editor").hidden || !modal.hidden) return;
  const tag = document.activeElement && document.activeElement.tagName; if(/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
  if(!copySel()) return;
  ev.preventDefault();
  // у text/plain — звичайний текст блоків (для інших програм і полів), самі блоки — в окремому типі
  const ns = [...S.sel].map(id => S.nodes.get(id)).filter(Boolean).sort((a, b) => (a.y - b.y) || (a.x - b.x)); const plain = ns.map(n => plainText(String(n.text || "")).trim()).filter(Boolean).join("\n");
  S.clipPlain = plain;
  try{ ev.clipboardData.setData("text/plain", plain || " "); ev.clipboardData.setData(CLIP_TYPE, JSON.stringify({mark:S.clipMark, nodes:S.clip.nodes, edges:S.clip.edges})); }catch(e){ /* буфер обміну недоступний */ }
  if(cut) deleteSel(); else toast("Скопійовано");
}
document.addEventListener("copy", ev => onCopyCut(ev, false));
document.addEventListener("cut", ev => onCopyCut(ev, true));
document.addEventListener("paste", ev => {
  if($("#editor").hidden || S.ro || !modal.hidden) return;
  const tag = document.activeElement && document.activeElement.tagName; if(/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
  if(ev.clipboardData && ev.clipboardData.files && ev.clipboardData.files.length) return; // вкладення обробляє 50-attachments
  let raw = ""; try{ raw = ev.clipboardData && ev.clipboardData.getData(CLIP_TYPE); }catch(e){ /* буфер обміну недоступний */ }
  if(raw){ const d = clipFromData(raw); if(d){ ev.preventDefault(); if(d.mark !== S.clipMark || !S.clip){ S.clip = {nodes:d.nodes, edges:d.edges}; S.clipMark = d.mark; S.pasteN = 0; } paste(); return; } }
  const text = ev.clipboardData && ev.clipboardData.getData("text/plain");
  if(S.clip && (!text || !text.trim() || (S.clipPlain && text.trim() === S.clipPlain))){ ev.preventDefault(); paste(); return; }
  if(!text || !text.trim()) return;
  ev.preventDefault();
  // службова позначка, яку клала в буфер попередня версія (відкрита ще в іншій вкладці): це не текст для блока
  if(/^studio-blocks:c[a-z0-9]+$/.test(text.trim())){ toast("Ці блоки скопійовано в старій версії сторінки: оновіть ту вкладку й скопіюйте ще раз"); return; }
  const lines = parseList(text);
  if(lines.length > 1) createChain(lines); else { const r = svg.getBoundingClientRect(); const [wx, wy] = toWorld(r.left + r.width/2, r.top + r.height/2); const id = uid("n"); commit([{k:"n", id, data:makeNode("process", wx, wy, {text:(lines[0] || text.trim()).slice(0, 2000)})}]); selectOnly([id]); }
});

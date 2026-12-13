/* ===================== Claude assistant ===================== */
let SAMPLE = null;
function diagramText(){
  const lines = [...S.nodes].filter(([,n]) => n.type !== "zone").map(([id, n]) => `[${id}] (${SHAPES[n.type] ? SHAPES[n.type].label : n.type}${n.who ? ", відповідальний: " + n.who : ""}${n.status ? ", статус: " + STATUS[n.status] : ""}) ${n.text.replace(/\n/g, " ")}${n.details ? " — деталі: " + n.details.replace(/\n/g, " ") : ""}`);
  const zones = [...S.nodes.values()].filter(n => n.type === "zone").map(n => "Зона: " + n.text);
  const edges = [...S.edges.values()].map(e => `${e.from} → ${e.to}${e.label ? " [" + e.label + "]" : ""}${e.style === "dotted" ? " (примітка)" : ""}`);
  return `Проєкт: ${(proj() && proj().name) || ""}\n${(proj() && proj().desc) || ""}\n${zones.join("\n")}\nБлоки:\n${lines.join("\n")}\nЗв'язки:\n${edges.join("\n")}`.slice(0, 24000);
}
function openAssistant(){
  openModal(`<div class="dlg wide" role="dialog" aria-label="Помічник Claude"><div class="dlg-h"><h2>${ic("sparkle")} Помічник Claude</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b">
      <div class="seg" id="aiMode"><button data-v="build" aria-pressed="true">Схема з тексту</button><button data-v="check" aria-pressed="false">Знайти суперечності</button><button data-v="gaps" aria-pressed="false">Що не врахували</button></div>
      <div id="aiBuild"><p class="hint">Вставте протокол зустрічі, опис процесу або список кроків. Claude побудує схему й додасть її праворуч від поточної.</p><textarea class="fld" id="aiT" rows="8" placeholder="Напр.: Менеджер створює замовлення… Якщо на складі 130 немає товару, формується переміщення з 120…"></textarea></div>
      <div id="aiOut" class="cm-t" style="background:var(--surface-2);border-radius:10px;padding:12px 14px;max-height:340px;overflow:auto" hidden></div>
    </div>
    <div class="dlg-f"><button class="btn" data-close>Закрити</button><button class="btn primary" id="aiGo">${ic("sparkle","sm")}Побудувати схему</button></div></div>`, m => {
    let mode = "build";
    $$("#aiMode [data-v]", m).forEach(b => b.addEventListener("click", () => { mode = b.dataset.v; $$("#aiMode [data-v]", m).forEach(x => x.setAttribute("aria-pressed", String(x === b))); $("#aiBuild", m).hidden = mode !== "build"; $("#aiGo", m).innerHTML = ic("sparkle","sm") + (mode === "build" ? "Побудувати схему" : "Проаналізувати схему"); }));
    $("#aiGo", m).addEventListener("click", () => { if($("#aiGo", m).getAttribute("aria-disabled") !== "true") runAssistant(mode, m); });
  });
}
async function runAssistant(mode, m){
  const out = $("#aiOut", m), go = $("#aiGo", m);
  const c = window.claude; if(!SAMPLE && c && c.use){ try{ SAMPLE = await c.use("sample"); }catch(e){ SAMPLE = null; } }
  if(!SAMPLE){ out.hidden = false; out.textContent = SELF ? "Помічник ІІ на сервері не налаштований: адміністратор має задати ANTHROPIC_API_KEY у файлі .env і перезапустити сервер." : "Помічник недоступний у цьому перегляді: Claude не дозволив сторінці звертатися до нього (наприклад, ви не ввійшли або доступ до артефакту лише на перегляд)."; return; }
  // кнопка — aria-disabled, а не disabled: фокус з неї не злітає; хід роботи — aria-busy і оголошення «Думаю…» / «Готово»
  go.setAttribute("aria-disabled", "true"); out.setAttribute("aria-busy", "true"); out.hidden = false; out.textContent = "Думаю…"; announce("Думаю…"); let done = false;
  try{
    if(mode === "build"){
      if(S.ro){ out.textContent = "У вас доступ лише на перегляд."; return; }
      const text = $("#aiT", m).value.trim(); if(!text){ out.textContent = "Вставте текст, з якого будувати схему."; return; }
      const roles = rolesOf(proj()).map(r => r.name).join(", ");
      const res = await SAMPLE.json(`Ти будуєш блок-схему бізнес-процесу українською мовою. З тексту нижче виділи кроки, рішення (розгалуження так/ні), старт і кінець, відкриті питання. Поверни ЛИШЕ JSON виду {"nodes":[{"key":"n1","type":"process|decision|terminal|question|io|system|note","text":"коротко, до 12 слів","who":"роль або порожньо"}],"edges":[{"from":"n1","to":"n2","label":"так/ні або порожньо"}]}. Не більше 40 блоків. Відомі ролі: ${roles || "немає"}.\n\nТекст:\n${text.slice(0, 20000)}`, {modelTier:"default", onText:({text}) => { out.textContent = "Будую схему…\n\n" + text.slice(-400); }});
      if(!window.dagre) await needDagre();
      insertAIGraph(res); closeModal(); toast("Схему додано. Ctrl+Z — скасувати");
    } else {
      const q = mode === "check" ? "Знайди в цій схемі суперечності, логічні розриви, кроки без виходу, рішення без гілок «так/ні», дублі та неоднозначності. Для кожної проблеми вкажи блок у квадратних дужках, як [id], і коротко запропонуй виправлення." : "Подивись на цю схему процесу й перелічи, що команда могла не врахувати: ризики, винятки, ролі, дані, строки, перевірки, відповідальних. Згрупуй і будь конкретним, посилайся на блоки як [id].";
      // режим «суперечності» отримує й перелік автоматичної перевірки (55-validate): помічник не повторює очевидне, а пояснює й доповнює
      const vi = mode === "check" ? validateScheme().slice(0, 40).map(x => `- ${x.nodes.slice(0, 3).map(id => "[" + id + "]").join(" ")} ${x.message}`).join("\n") : "";
      const r = await SAMPLE(`${q}\nВідповідай українською, стисло, списком.${vi ? "\n\nАвтоматична перевірка вже знайшла (врахуй, не повторюй дослівно):\n" + vi : ""}\n\n${diagramText()}`, {modelTier:"default", ...(SELF ? {task:mode} : {}), onText:({text}) => { out.textContent = text; }});
      out.textContent = r.text; linkifyIds(out); done = true;
    }
  }catch(e){ out.textContent = SELF && e && e.serverMessage ? e.serverMessage : e && e.code === "not_granted" ? "Потрібен дозвіл на використання помічника. Спробуйте ще раз і дозвольте доступ." : e && e.code === "rate_limited" ? "Забагато запитів. Зачекайте хвилину." : "Не вдалося отримати відповідь. Спробуйте ще раз."; }
  finally{ go.removeAttribute("aria-disabled"); out.removeAttribute("aria-busy"); if(done) announce("Готово"); else if(go.isConnected && !out.hidden && out.textContent && out.textContent !== "Думаю…") announce(out.textContent.slice(0, 200)); }
}
function linkifyIds(el){
  el.innerHTML = esc(el.textContent).replace(/\[([a-zA-Z0-9_-]{2,24})\]/g, (m0, id) => S.nodes.has(id) ? `<button class="tag" data-aigo="${id}" style="border:0;cursor:pointer">${esc(firstLine(S.nodes.get(id).text).slice(0, 30))}</button>` : m0);
  $$("[data-aigo]", el).forEach(b => b.addEventListener("click", () => { closeModal(); selectOnly([b.dataset.aigo]); centerOn(b.dataset.aigo); }));
}
function insertAIGraph(res){
  const nodes = (res && res.nodes || []).filter(n => n && n.key && n.text).slice(0, 60); if(!nodes.length) throw new Error("empty");
  const map = {}, ops = [];
  for(const n of nodes){ const type = SHAPES[n.type] && n.type !== "zone" ? n.type : "process"; const id = uid("n"); map[n.key] = id; const d = makeNode(type, 0, 0, {text:String(n.text).slice(0, 300), who:n.who ? String(n.who).slice(0, 40) : ""}); d.h = Math.max(d.h, fitH(d)); ops.push({k:"n", id, data:d}); }
  const edges = (res.edges || []).filter(e => map[e.from] && map[e.to]);
  if(window.dagre){
    const g = new dagre.graphlib.Graph(); g.setGraph({rankdir:"TB", nodesep:56, ranksep:64}); g.setDefaultEdgeLabel(() => ({}));
    for(const o of ops) g.setNode(o.id, {width:o.data.w, height:o.data.h}); for(const e of edges) g.setEdge(map[e.from], map[e.to]);
    dagre.layout(g); for(const o of ops){ const q = g.node(o.id); o.data.x = q.x - o.data.w/2; o.data.y = q.y - o.data.h/2; }
  } else ops.forEach((o, i) => { o.data.x = 0; o.data.y = i * 140; });
  const b = bbox(S.nodes.keys()); const ox = b ? b.x + b.w + 160 : 0, oy = b ? b.y : 0;
  for(const o of ops){ o.data.x = snapV(o.data.x + ox); o.data.y = snapV(o.data.y + oy); }
  for(const e of edges) ops.push({k:"e", id:uid("e"), data:makeEdge(map[e.from], map[e.to], {label:String(e.label || "").slice(0, 40), style:e.from && nodes.find(n => n.key === e.from)?.type === "question" ? "dotted" : "solid"})});
  ensureRoles(ops.filter(o => o.k === "n").map(o => o.data.who));
  commit(ops); fit(false, ops.filter(o => o.k === "n").map(o => o.id));
}

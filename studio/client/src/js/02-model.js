/* ===================== model ===================== */
const SHAPES = {
  process: {label:"Крок", w:220, h:84, text:"Крок", color:"default"},
  decision:{label:"Рішення", w:210, h:132, text:"Умова?", color:"blue"},
  terminal:{label:"Старт / кінець", w:200, h:60, text:"Старт", color:"ink"},
  io:      {label:"Дані / документ", w:220, h:84, text:"Дані", color:"teal"},
  system:  {label:"Система / база даних", w:200, h:100, text:"Система", color:"violet"},
  question:{label:"Відкрите питання", w:260, h:96, text:"Питання?", color:"amber"},
  note:    {label:"Нотатка", w:240, h:100, text:"Нотатка", color:"grey"},
  text:    {label:"Текст / заголовок", w:260, h:48, text:"Заголовок", color:"default"},
  zone:    {label:"Зона / доріжка", w:640, h:420, text:"Зона", color:"grey"}
};
const SHAPE_KEYS = Object.keys(SHAPES);
const COLORS = ["default","blue","teal","green","amber","red","violet","grey","ink"];
const COLOR_NAMES = {default:"Звичайний", blue:"Синій", teal:"Бірюзовий", green:"Зелений", amber:"Жовтий", red:"Червоний", violet:"Фіолетовий", grey:"Сірий", ink:"Контрастний"};
const STATUS = {"":"Без статусу", discuss:"Обговорюється", agreed:"Погоджено", done:"Зроблено", rejected:"Відкинуто"};
/* значок статусу розрізняється не лише кольором: «Зроблено» — подвійна галочка (✔✔), «Погоджено» — одна */
const STATUS_BADGE = {discuss:["amber","…"], agreed:["green","✓"], done:["blue","✔✔"], rejected:["red","✕"]};
const ICONS = {i_wh:"Склад", i_store:"Маркет", i_truck:"Доставка", i_doc:"Документ", i_money:"Оплата", i_cart:"Замовлення", i_clock:"Час / строк", i_alert:"Ризик", i_person:"Людина", i_db:"База / 1С", i_check:"Перевірка"};
const safeCol = c => COLORS.includes(c) ? c : "grey";
const num = (v, d, lo = -1e6, hi = 1e6) => typeof v === "number" && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
const MAX_TEXT = 20000, MAX_DETAILS = 80000;
/* Підколекції проєкту (claude.ai видаляє їх разом із проєктом, перенос між копіями — без files/filedata).
   Сумісність форматів: старі й нові вкладки працюють з однією базою, тож нове читає старе і навпаки:
   - журнал (claude.ai): новий клієнт пише один документ logring/ring {e:{id:запис}} і читає його разом з окремими записами log
     (їх ще можуть писати старі вкладки), зливаючи їх у ring при наступному записі; ring лежить поза log, тож старі вкладки його не бачать;
     сервер пише журнал, як і раніше, окремими записами log;
   - версії: завжди частинами (versions/{id} = {name,at,chunks,count} + verdata/{id}_{i}); старі вбудовані версії ({nodes,edges}) читаються як раніше;
   - вкладення: orphanAt — коли блок вкладення зник (старі клієнти поле ігнорують, при прибиранні дивляться на at). */
const PROJECT_COLS = ["nodes", "edges", "versions", "verdata", "comments", "log", "logring", "votes", "files", "filedata"];
/* Нормалізація документів із бази й імпорту: числа скінченні, кольори з палітри, текст рядком */
function cleanNode(n){
  const t = SHAPES[n.type] ? n.type : "process", s = SHAPES[t];
  const o = {...n, type:t, x:num(n.x, 0), y:num(n.y, 0), w:num(n.w, s.w, 20, 20000), h:num(n.h, s.h, 20, 20000), text:(typeof n.text === "string" ? n.text : n.text == null ? "" : String(n.text)).slice(0, MAX_TEXT)};
  if(o.color !== undefined && !COLORS.includes(o.color)) delete o.color;
  if(o.fs !== undefined) o.fs = num(o.fs, 15, 8, 96);
  // невідомі значення (напр. записані агентом напряму в базу) не повинні показуватися як «undefined»
  if(o.status !== undefined && !(typeof o.status === "string" && Object.hasOwn(STATUS, o.status))) delete o.status;
  if(o.icon !== undefined && typeof o.icon !== "string") delete o.icon;
  for(const k of ["details", "link", "group"]) if(o[k] !== undefined && typeof o[k] !== "string") delete o[k];
  if(o.details && o.details.length > MAX_DETAILS) o.details = o.details.slice(0, MAX_DETAILS); // документ сховища — до 256 КБ
  if(o.fields !== undefined && (!o.fields || typeof o.fields !== "object" || Array.isArray(o.fields))) delete o.fields;
  if(o.task !== undefined && (!o.task || typeof o.task !== "object" || Array.isArray(o.task))) delete o.task;
  if(o.who !== undefined && typeof o.who !== "string") o.who = String(o.who);
  return o;
}
function cleanEdge(e){
  const o = {...e};
  if(o.color !== undefined && !COLORS.includes(o.color)) delete o.color;
  if(Array.isArray(o.wp)) o.wp = o.wp.filter(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1])).slice(0, 50).map(p => [+p[0], +p[1]]); else delete o.wp;
  for(const k of ["mx", "my", "fp", "tp"]) if(o[k] !== undefined && !(typeof o[k] === "number" && isFinite(o[k]))) delete o[k];
  if(o.label != null && typeof o.label !== "string") o.label = String(o.label);
  return o;
}
/* нова стрілка з типовими властивостями; undefined у extra не затирає типове значення */
const EDGE_DEFAULTS = {route:"elbow", style:"solid", arrow:"end", fromSide:"auto", toSide:"auto"};
function makeEdge(from, to, extra){
  const e = {from, to, label:"", ...EDGE_DEFAULTS};
  if(extra) for(const k in extra) if(extra[k] !== undefined) e[k] = extra[k];
  return e;
}
const colorOf = n => COLORS.includes(n.color) ? n.color : (SHAPES[n.type] || SHAPES.process).color;

/* ---- списки ролей і аркушів зберігаються як карти {id:{…}}: два учасники, що одночасно додають елементи, не затирають один одного ---- */
function mapList(m, legacy, pre){
  if(m && typeof m === "object" && !Array.isArray(m)) return Object.entries(m).filter(([, v]) => v && typeof v === "object").map(([id, v]) => ({id, ...v})).sort((a, b) => (a.ord || 0) - (b.ord || 0) || String(a.id).localeCompare(String(b.id)));
  return (Array.isArray(legacy) ? legacy : []).filter(v => v && typeof v === "object").map((v, i) => ({...v, id:v.id || pre + i, ord:i}));
}
const rolesOf = p => p ? mapList(p.rolesM, p.roles, "L") : [];
const sheetsOf = p => p ? mapList(p.sheetsM, p.sheets, "L") : [];
/* патч для документа проєкту: лише змінені елементи; видалені позначаються {__delete__:true}; старий масив прибирається */
function listPatch(p, mapKey, legacyKey, list){
  const old = p[mapKey] && typeof p[mapKey] === "object" && !Array.isArray(p[mapKey]) ? p[mapKey] : null;
  const oldList = old ? null : (Array.isArray(p[legacyKey]) ? mapList(null, p[legacyKey], "L") : []);
  const cur = old || Object.fromEntries(oldList.map(({id, ...r}) => [id, r]));
  const mp = {}; const seen = new Set();
  list.forEach((it, i) => { const {id, ...rest} = it; seen.add(id); const nv = {...rest, ord:i}; if(!old || JSON.stringify(cur[id]) !== JSON.stringify(nv)) mp[id] = nv; });
  for(const id of Object.keys(cur)) if(!seen.has(id)) mp[id] = {__delete__:true};
  const patch = {[mapKey]:mp}; if(Array.isArray(p[legacyKey])) patch[legacyKey] = {__delete__:true};
  return patch;
}
function mergePatch(base, patch){
  const out = {...(base || {})};
  for(const [k, v] of Object.entries(patch)){
    if(v && typeof v === "object" && !Array.isArray(v)){
      if(v.__delete__ === true){ delete out[k]; continue; }
      out[k] = mergePatch(out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) ? out[k] : {}, v);
    } else out[k] = v;
  }
  return out;
}
function saveRoles(list){ const p = proj(); if(p) updateProject(S.pid, listPatch(p, "rolesM", "roles", list)); }
/* додає до проєкту ролі з цими назвами, яких ще немає (колір — перший не зайнятий); true — якщо щось додано */
function ensureRoles(names){
  const roles = rolesOf(proj()); let added = false;
  for(const v of names) if(v && !roles.some(r => r.name === v)){ const used = roles.map(r => r.color); roles.push({id:uid("r"), name:v, color:COLORS.slice(1, 8).find(c => !used.includes(c)) || "grey"}); added = true; }
  if(added) saveRoles(roles);
  return added;
}
/* лічильник змін вмісту: ключ для кешів геометрії, номерів, мінікарти, перевірки */
function bumpVer(){ S.ver++; }
function saveSheets(list){ const p = proj(); if(p) updateProject(S.pid, listPatch(p, "sheetsM", "sheets", list)); }

/* ===================== utilities ===================== */
/* шрифти підключаються зі скрипту, а не тегом у <head>: повільний або недоступний сервер шрифтів не затримує показ студії.
   Власний сервер віддає власні копії шрифтів (без звернень до сторонніх хостів) */
(() => { try{ const l = document.createElement("link"); l.rel = "stylesheet"; l.href = TARGET === "server" ? "vendor/fonts/fonts.css" : "https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600&display=swap"; document.head.appendChild(l); }catch(e){ /* шрифти не обов'язкові */ } })();
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const wf = s => String(s).toWellFormed ? String(s).toWellFormed() : String(s).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
const cut = (s, n) => { const a = Array.from(String(s ?? "")); return a.length > n ? a.slice(0, n).join("") : String(s ?? ""); };
const clone = o => o == null ? null : JSON.parse(JSON.stringify(o));
const uid = p => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const firstLine = t => String(t || "").split("\n")[0].trim();
/* на Mac модифікатор — ⌘ (обробники клавіш і так приймають metaKey) */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
const macKeys = s => IS_MAC ? String(s).replace(/\bCtrl(\+| )?/g, "⌘").replace(/\bAlt\b/g, "⌥") : String(s);
/* toast(текст, {action:{label, run}, ms, error}): час — щонайменше 60 мс на символ, під курсором не зникає; помилка — з кнопкою закриття, сама не ховається */
function toast(msg, {action, ms, error} = {}){
  const t = $("#toast"); msg = macKeys(msg); clearTimeout(toast.t);
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="tb" type="button">${esc(action.label)}</button>` : ""}${error ? `<button class="tx" type="button" aria-label="Закрити">${ic("x", "sm")}</button>` : ""}`;
  t.classList.toggle("err", !!error); t.hidden = false; announce(msg, error);
  if(action) t.querySelector(".tb").onclick = () => { hideToast(); action.run(); };
  if(error){ t.querySelector(".tx").onclick = hideToast; t.onmouseenter = t.onmouseleave = null; return; }
  const dur = Math.max(ms || 2800, String(msg).length * 60), arm = () => { clearTimeout(toast.t); toast.t = setTimeout(hideToast, dur); };
  t.onmouseenter = () => clearTimeout(toast.t); t.onmouseleave = arm; arm();
}
/* оголошення для екранного читача: живі області #sr (ввічливо) і #srA (помилки) існують від початку, текст — у наступному кадрі після очищення,
   тож те саме повідомлення двічі поспіль теж зачитується */
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
function announce(msg, assertive){
  const el = document.getElementById(assertive ? "srA" : "sr"); if(!el) return;
  el.textContent = ""; cancelAnimationFrame(announce["r" + !!assertive]);
  announce["r" + !!assertive] = requestAnimationFrame(() => { el.textContent = String(msg); });
}
/* «Повернути» в тості скасовує саме цю дію: якщо після неї вже були інші зміни (або дія нічого не записала, prev — вершина до неї) — лише підказка */
function undoAction(prev){ const rec = S.undo[S.undo.length - 1], pid = S.pid; if(!rec || rec === prev) return null; return {label:"Повернути", run:() => { if(S.pid === pid && S.undo[S.undo.length - 1] === rec) undo(); else toast(macKeys("Після цього вже були інші зміни: скасуйте їх по черзі (Ctrl+Z)")); }}; }
function hideToast(){ const t = $("#toast"); clearTimeout(toast.t); if(t){ t.hidden = true; t.onmouseenter = t.onmouseleave = null; } }
/* фокус до перебудови вмісту контейнера (innerHTML): ключ — #id або перший data-атрибут; restoreFocus повертає його на новий елемент із тим самим ключем */
/* ptrEl — останній елемент керування, клацнутий мишею (41-keyboard): після перебудови «мишача» кнопка лишається «мишачою», і Delete та цифри діють на схему */
let ptrEl = null;
function focusKey(root, a = document.activeElement){
  if(!a || a === root || !root.contains(a)) return null;
  const d = a.id ? null : [...a.attributes].find(x => x.name.startsWith("data-") && !/^data-tip(-pos|l)?$/.test(x.name));
  const k = a.id ? "#" + CSS.escape(a.id) : d ? `[${d.name}="${CSS.escape(d.value)}"]` : null;
  if(k) focusKey.ptr = a === ptrEl ? k : null;
  return k;
}
function restoreFocus(root, key){ if(!key || root.contains(document.activeElement)) return; let el = null; try{ el = root.querySelector(key); }catch(e){ /* невалідний селектор — фокус не відновлюємо */ } if(el && !el.disabled) try{ el.focus({preventScroll:true}); if(focusKey.ptr === key && document.activeElement === el) ptrEl = el; }catch(e){ /* елемент уже не може отримати фокус */ } }
/* назви для кнопок-іконок із підказки data-tip («Назва · клавіша»): aria-label (або aria-description, якщо на кнопці є видимий текст) і aria-keyshortcuts.
   Підказка змінилася — назва теж (позначка data-tipl: назву поставив tipNames, а не розмітка) */
const KEYNAME = {"Del":"Delete", "Esc":"Escape", "←":"ArrowLeft", "→":"ArrowRight", "↑":"ArrowUp", "↓":"ArrowDown", "−":"-", "пробіл":"Space"};
function tipKeys(k){
  k = String(k || "").replace(/^клавіша\s+/i, "").split(/\s+або\s+/)[0].trim(); if(!k) return "";
  const v = k.replace(/⌘\s*/g, "Meta+").replace(/\b(Ctrl|Shift|Alt)[ +]/g, (m, x) => (x === "Ctrl" ? "Control" : x) + "+").split("+").map(x => KEYNAME[x] || x).join("+");
  return /^[\w?\/=+\-]+$/.test(v) ? v : "";
}
function tipNames(root = document){
  const els = root.querySelectorAll ? [...(root.matches && root.matches("[data-tip]") ? [root] : []), ...root.querySelectorAll("[data-tip]")] : [];
  for(const b of els){
    const auto = b.hasAttribute("data-tipl"); if(b.hasAttribute("aria-label") && !auto) continue;
    const [l, k] = b.dataset.tip.split(" · "), txt = (b.textContent || "").trim();
    if(txt.length > 2 && !auto){ if(txt !== l && b.getAttribute("aria-description") !== l) b.setAttribute("aria-description", l); }
    else if(b.getAttribute("aria-label") !== l){ b.setAttribute("aria-label", l); b.setAttribute("data-tipl", ""); }
    const ks = tipKeys(k); if(ks){ if(b.getAttribute("aria-keyshortcuts") !== ks) b.setAttribute("aria-keyshortcuts", ks); } else if(b.hasAttribute("aria-keyshortcuts") && auto) b.removeAttribute("aria-keyshortcuts");
  }
}
function ago(t){
  if(!t) return "";
  const s = Math.round((Date.now() - t) / 1000);
  if(s < 60) return "щойно";
  const m = Math.round(s / 60); if(m < 60) return m + " хв тому";
  const h = Math.round(m / 60); if(h < 24) return h + " год тому";
  const d = Math.round(h / 24); if(d < 7) return d + " дн тому";
  try{ return new Date(t).toLocaleDateString("uk-UA", {day:"numeric", month:"short", year:"numeric"}); }catch(e){ return ""; }
}
function fmtDate(t){ try{ return new Date(t).toLocaleString("uk-UA", {day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit"}); }catch(e){ return ""; } }
function plural(n, one, few, many){ const a = n % 10, b = n % 100; return n + " " + (a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many); }

const IP = {
  back:'<path d="M15 18l-6-6 6-6"/>', fwd:'<path d="M9 18l6-6-6-6"/>', plus:'<path d="M12 5v14M5 12h14"/>', search:'<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  undo:'<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>', redo:'<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  minus:'<path d="M5 12h14"/>', fit:'<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', download:'<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  history:'<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5M12 7.5V12l3 2"/>', help:'<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.9.7c0 1.7-2.5 2.1-2.5 3.9M12 17h.01"/>',
  more:'<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
  trash:'<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>', copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  open:'<path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', panel:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  hand:'<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14c0 3.9-2.6 6.5-6 6.5-2.4 0-3.9-1.1-5.2-3.1l-2-3.4a1.5 1.5 0 0 1 2.5-1.7L8 14"/>',
  pointer:'<path d="M5.5 3.5l13 7.5-5.6 1.5-2.9 6.5z"/>', x:'<path d="M6 6l12 12M18 6L6 18"/>', check:'<path d="M5 12.5l4.5 4.5L19 7"/>',
  edit:'<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>', image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 9"/>',
  code:'<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>', upload:'<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>', map:'<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="11" y="9" width="6" height="6" rx="1"/>',
  front:'<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4"/>',
  backz:'<rect x="4" y="4" width="11" height="11" rx="2"/><path d="M9 15v4a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-4" stroke-dasharray="2 2.5"/>',
  alignL:'<path d="M4 4v16M8 7h11v4H8zM8 14h6v4H8z"/>', alignC:'<path d="M12 3v18M6 7h12v4H6zM8.5 14h7v4h-7z"/>', alignR:'<path d="M20 4v16M5 7h11v4H5zM10 14h6v4h-6z"/>',
  alignT:'<path d="M4 4h16M7 8h4v11H7zM14 8h4v6h-4z"/>', alignM:'<path d="M3 12h18M7 6h4v12H7zM14 8.5h4v7h-4z"/>', alignB:'<path d="M4 20h16M7 5h4v11H7zM14 10h4v6h-4z"/>',
  distH:'<path d="M4 4v16M20 4v16M9.5 8h5v8h-5z"/>', distV:'<path d="M4 4h16M4 20h16M8 9.5h8v5H8z"/>',
  grid:'<path d="M4 4h16v16H4zM4 10h16M4 15h16M10 4v16M15 4v16" stroke-width="1.3"/>', link:'<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  i_wh:'<path d="M3 10l9-6 9 6v10H3z"/><path d="M7 20v-6h10v6M7 17h10"/>', i_truck:'<path d="M2.5 6.5h11v10h-11zM13.5 10h4l3 3.5v3h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  i_doc:'<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 15.5h6"/>', i_money:'<rect x="3" y="6.5" width="18" height="11" rx="2"/><circle cx="12" cy="12" r="2.5"/>',
  i_cart:'<path d="M3 4.5h2.5l2 10.5h10l2-7.5H7"/><circle cx="9" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/>', i_clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  i_alert:'<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5h.01"/>', i_person:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  i_db:'<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>', i_store:'<path d="M4 9.5l1.5-5h13L20 9.5M4 9.5h16v10.5H4zM4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0M10 20v-5h4v5"/>',
  i_check:'<circle cx="12" cy="12" r="8.5"/><path d="M8 12.5l2.7 2.7L16 9.5"/>',
  gear:'<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  lock:'<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2"/>', unlock:'<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7M12 14.5v2"/>',
  bookmark:'<path d="M6.5 4h11v16.5L12 16.5l-5.5 4z"/>', template:'<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9h17M9 9v11.5"/>',
  pdf:'<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 13.5h1.5a1.5 1.5 0 0 1 0 3H9v-5M9 16.5v1.5"/>', vector:'<path d="M5 18.5C8 9 16 15 19 5.5"/><rect x="3" y="16.5" width="4" height="4" rx=".8"/><rect x="17" y="3.5" width="4" height="4" rx=".8"/>',
  star:'<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  hash:'<path d="M5 9h14M5 15h14M10 4l-2 16M16 4l-2 16"/>', filter:'<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  target:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>', play:'<path d="M7 4.5v15l12-7.5z"/>',
  list:'<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>', task:'<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12.5l2.8 2.8L16.5 9"/>',
  sparkle:'<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  thumb:'<path d="M7.5 10.5v9h-3v-9zM7.5 10.5l3.5-7c1.4 0 2.5 1.1 2.5 2.5v3h5a2 2 0 0 1 2 2.3l-1.2 6.5a2 2 0 0 1-2 1.7H7.5"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
  moon:'<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  layout:'<rect x="3.5" y="3.5" width="7" height="5" rx="1.2"/><rect x="13.5" y="15.5" width="7" height="5" rx="1.2"/><rect x="3.5" y="15.5" width="7" height="5" rx="1.2"/><path d="M7 8.5v7M7 12h10.5v3.5"/>',
  comment:'<path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z"/>',
  send:'<path d="M4 12l16-7-6 16-3-6.5z"/><path d="M11 14.5L20 5"/>', user:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  folder:'<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  s_process:'<rect x="3" y="6.5" width="18" height="11" rx="2"/>', s_decision:'<path d="M12 3.2l8.8 8.8-8.8 8.8L3.2 12z"/>',
  s_terminal:'<rect x="2.8" y="7" width="18.4" height="10" rx="5"/>', s_io:'<path d="M7 6.5h14L17 17.5H3z"/>',
  s_system:'<ellipse cx="12" cy="6.5" rx="7.5" ry="2.7"/><path d="M4.5 6.5v11c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7v-11"/>',
  s_question:'<rect x="3" y="5" width="18" height="14" rx="2.5" stroke-dasharray="3 2.4"/><path d="M10 10a2 2 0 1 1 2.6 1.9c-.5.2-.6.6-.6 1.1M12 15.6h.01"/>',
  s_note:'<path d="M4.5 4.5h15v10l-5 5h-10z"/><path d="M14.5 19.5v-5h5"/>', s_text:'<path d="M5.5 6h13M12 6v13M9 19h6"/>',
  s_zone:'<rect x="3" y="4" width="18" height="16" rx="2.5" stroke-dasharray="3 2.4"/><path d="M3 9h18"/>'
};
const ic = (n, cls) => `<svg class="i ${cls || ""}" viewBox="0 0 24 24" aria-hidden="true">${IP[n] || ""}</svg>`;
const LOGO = '<svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3.5" width="8" height="6" rx="1.6" fill="#2dc8b0"/><rect x="13" y="14.5" width="8" height="6" rx="1.6" fill="#fff"/><path d="M7 9.5v3.5a1.5 1.5 0 0 0 1.5 1.5H13" stroke="#fff" stroke-width="1.8"/><circle cx="17" cy="6.5" r="2.6" stroke="#fff" stroke-width="1.6"/></svg>';

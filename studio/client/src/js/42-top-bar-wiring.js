/* ===================== top bar wiring ===================== */
/* «← WikiRazom» лише у серверній збірці (у claude.ai посилання немає) */
if(!SELF) $$(".wiki-back").forEach(el => el.remove());
$("#eHome").addEventListener("click", () => go(null));
$("#eAI").innerHTML = ic("sparkle"); $("#eAI").addEventListener("click", openAssistant);
$("#eSearch").innerHTML = ic("search"); $("#eSearch").addEventListener("click", openSearch);
$("#eVersions").innerHTML = ic("history"); $("#eVersions").addEventListener("click", openVersions);
$("#eExport").innerHTML = ic("download"); $("#eExport").addEventListener("click", ev => openExport(ev.currentTarget));
if(IS_MAC) $$("[data-tip*=Ctrl]").forEach(b => b.dataset.tip = macKeys(b.dataset.tip));
$("#eHelp").innerHTML = ic("help"); $("#eHelp").addEventListener("click", openHelp);
/* На телефоні частина кнопок шапки ховається в меню «Ще», щоб назва проєкту й решта кнопок вміщалися */
$("#eMore").innerHTML = ic("more"); $("#eMore").addEventListener("click", ev => showMenu(ev.currentTarget, [
  {mh:setSaveState.txt || "Ще дії"},
  {icon:"history", label:"Версії", act:openVersions},
  {icon:"task", label:"Протокол зустрічі", act:openProtocol},
  {icon:"download", label:"Експорт та імпорт", act:() => openExport($("#eMore"))},
  {icon:"gear", label:"Налаштування", act:() => openSettings()},
  {icon:currentTheme() === "dark" ? "sun" : "moon", label:currentTheme() === "dark" ? "Світла тема" : "Темна тема", act:() => applyTheme(currentTheme() === "dark" ? "light" : "dark", true)},
  {icon:"help", label:"Гарячі клавіші", act:openHelp}]));
$("#eInsp").innerHTML = ic("panel"); $("#eInsp").addEventListener("click", () => { toggleInsp(); S.inspPinned = S.inspOpen && !S.sel.size && !S.selEdge; }); // відкрито без виділення — огляд проєкту: зняття виділення панель не закриває
/* тема: явний вибір (кнопка) зберігається; без нього — як у системі (prefers-color-scheme), і стежимо за її зміною */
const DARK_MQ = matchMedia("(prefers-color-scheme: dark)");
// попередні версії записували «light» при кожному запуску, тож збережене «light» без позначки studio-theme-set — не вибір людини; «dark» — завжди вибір
function storedTheme(){ try{
  if(WIKI){
    const choice = localStorage.getItem("mantine-color-scheme-value");
    return choice === "light" || choice === "dark" ? choice : null;
  }
  const v = localStorage.getItem("studio-theme"); return v === "dark" || (v === "light" && localStorage.getItem("studio-theme-set")) ? v : null; }catch(e){ return null; } }
function currentTheme(){ return storedTheme() || (DARK_MQ.matches ? "dark" : "light"); }
function applyTheme(t, persist){
  document.documentElement.setAttribute("data-app-theme", t);
  if(persist) try{
    if(WIKI) localStorage.setItem("mantine-color-scheme-value", t);
    else { localStorage.setItem("studio-theme", t); localStorage.setItem("studio-theme-set", "1"); }
  }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ }
  $$(".themeBtn").forEach(b => { b.innerHTML = ic(t === "dark" ? "sun" : "moon"); b.dataset.tip = t === "dark" ? "Світла тема" : "Темна тема"; b.setAttribute("aria-label", b.dataset.tip); });
  if(S.pid){ render(); drawMini(); }
}
$$(".themeBtn").forEach(b => b.addEventListener("click", () => applyTheme(currentTheme() === "dark" ? "light" : "dark", true)));
try{ DARK_MQ.addEventListener("change", () => { if(!storedTheme()) applyTheme(currentTheme()); }); }catch(e){ /* старий браузер без matchMedia.addEventListener */ }
applyTheme(currentTheme());
$("#logo1").innerHTML = LOGO; $("#logo2").innerHTML = LOGO;
$("#hSearchIc").outerHTML = ic("search");
$("#hNew").innerHTML = ic("plus") + "Новий проєкт";
if(matchMedia("(max-width:860px)").matches) S.inspOpen = false;

function setReadOnly(on){
  if(S.ro === on && document.body.classList.contains("ro") === on) return;
  S.ro = on; document.body.classList.toggle("ro", on);
  setSaveState();
  renderInspector(true); render(); renderHome();
}

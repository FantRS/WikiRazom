/* ===================== налаштування ===================== */
/* збірка вставляє повний agent-docs.md (сервер) або лише розділи про формат даних, від «## Блок…» (claude.ai) */
const AGENT_DOCS = __AGENT_DOCS__;
const CLAUDE_AGENT_DOCS = SELF ? "" : `# Студія схем у claude.ai: інструкція для Claude-агента

Дані студії лежать у спільній базі артефакту. Агент Claude із доступом до інструмента ArtifactData читає й пише їх напряму за адресою артефакту (${"{URL}"}).

- Проєкти: колекція \`projects\`, документ \`projects/{pid}\`.
- Блоки: \`projects/{pid}/nodes/{id}\`, стрілки: \`projects/{pid}/edges/{id}\`.
- Операції: \`set\` (створити/замінити), \`update\` (змінити поля; документ уже має існувати), \`delete\`. Для багатьох записів використовуй \`batch\`.

` + AGENT_DOCS;

function settingsTabs(){
  if(SELF){
    const t = [["profile", "Профіль"]];
    if(!WIKI && ST.me && ST.me.role === "admin") t.push(["users","Користувачі"],["tokens","API-токени"]);
    if(ST.me && ST.me.role === "admin") t.push(["backup", "Резервні копії"], ["digest", "Щотижневий дайджест"], ["integr", "Інтеграції"], ["audit", "Журнал дій"], ["data", "Імпорт і відновлення"]);
    t.push(["agents", "Для агентів"]);
    return t;
  }
  return [["agents", "Для агентів"], ["transfer", "Перенесення на сервер"]];
}
function openSettings(tab){
  const tabs = settingsTabs(); tab = tabs.some(t => t[0] === tab) ? tab : tabs[0][0];
  openModal(`<div class="dlg wide set" role="dialog" aria-label="Налаштування"><div class="dlg-h"><h2>Налаштування</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="set-body"><nav class="set-nav" aria-label="Розділи">${tabs.map(([k, n]) => `<button data-stab="${k}" aria-pressed="${k === tab}">${esc(n)}</button>`).join("")}</nav><div class="set-pane" id="setPane"><p class="hint">Завантажую…</p></div></div></div>`, m => {
    $$("[data-stab]", m).forEach(b => b.addEventListener("click", () => openSettings(b.dataset.stab)));
    const pane = $("#setPane", m);
    Promise.resolve(SETTINGS_TABS[tab](pane)).catch(e => { pane.innerHTML = `<p class="auth-err">${esc((e && (e.serverMessage || e.message)) || "Помилка")}</p>`; });
  });
}
const sBusy = (btn, fn) => async () => { btn.disabled = true; try{ await fn(); }finally{ btn.disabled = false; } };
const sErr = e => toast((e && (e.serverMessage || e.message)) || "Не вдалося виконати дію");
async function pickFile(accept, asText = true){
  return new Promise(res => {
    const i = document.createElement("input"); i.type = "file"; i.accept = accept;
    i.onchange = async () => { const f = i.files[0]; if(!f) return res(null); res({name:f.name, data:asText ? await f.text() : await f.arrayBuffer(), file:f}); };
    i.click();
  });
}
const SETTINGS_TABS = {
  agents(pane){
    const base = SELF ? location.origin : ARTIFACT_URL;
    const text = (SELF ? AGENT_DOCS : CLAUDE_AGENT_DOCS).replace(/\{URL\}/g, base);
    const mcp = SELF ? mcpSetupHTML() : null;
    pane.innerHTML = (mcp ? mcp.html + (ST.me && ST.me.role === "admin" ? `<div id="whBox"></div>` : "") : "") + `<h3>Інструкція для ІІ-агента</h3><p class="hint">${SELF ? "Дайте агентові цей текст і токен, створений у WikiRazom: він зможе читати та будувати схеми. Той самий текст віддає сервер за адресою <code>/api/docs</code>." : "Дайте цей текст агентові Claude, що має доступ до ArtifactData: він працюватиме зі схемами напряму в базі артефакту."}</p>
      <div class="row-btns"><button class="btn primary" id="agCopy">Копіювати інструкцію</button><button class="btn" id="agSave">Завантажити .md</button></div><pre class="pre tall">${esc(text)}</pre>`;
    $("#agCopy", pane).addEventListener("click", () => { if(navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast("Скопійовано"), () => showCopyDialog(text, "Інструкція для агента")); else showCopyDialog(text, "Інструкція для агента"); });
    $("#agSave", pane).addEventListener("click", () => saveFile("studio-agent.md", text));
    if(mcp && $("#whBox", pane)) webhooksPane($("#whBox", pane));
  }
};
$$(".settingsBtn").forEach(b => { b.innerHTML = ic("gear"); b.addEventListener("click", () => openSettings()); });

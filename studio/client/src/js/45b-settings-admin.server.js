/* ===================== налаштування: профіль і адміністрування (лише власний сервер) ===================== */
const ROLE_NAMES = {admin:"Адміністратор", editor:"Редактор", viewer:"Глядач"};
const fmtWhen = t => t ? fmtDate(t) : "—";
Object.assign(SETTINGS_TABS, {
  async users(pane) {
    const {users} = await api("GET","admin/users");
    pane.innerHTML = "<h3>Користувачі</h3>" + users.map(u=>`<p>${esc(u.name || u.login)} · ${esc(u.role)}</p>`).join("");
  },
  async tokens(pane) {
    const {tokens} = await api("GET","admin/tokens");
    pane.innerHTML = "<h3>API-токени</h3>" + (tokens.length ? tokens.map(t=>`<p>${esc(t.name)} · ${esc(t.scope)}</p>`).join("") : "<p>Токенів ще немає</p>");
  },
  async profile(pane){
    pane.innerHTML = `<h3>Профіль</h3><div class="form">
      <div class="hint">Ім'я: <b>${esc(ST.me.name)}</b> · логін: <b>${esc(ST.me.login || "")}</b> · роль: <b>${esc(ROLE_NAMES[ST.me.role] || ST.me.role)}</b></div></div>
      <h3>Облікові записи й токени</h3>
      <p class="hint">Облікові записи й токени керуються в WikiRazom: користувачі, паролі, доступ до просторів і токени агентів.</p>
      <div><a class="btn" href="/admin">Відкрити адміністрування WikiRazom</a></div>
      <h3>Сесія</h3><div><button class="btn" id="sfOut">Вийти з облікового запису</button></div>`;
    $("#sfOut", pane).addEventListener("click", async () => { try{ await api("POST", "auth/logout", {}); }catch(e){ /* сервер недоступний — обробляється нижче */ } location.reload(); });
  },
  async backup(pane){
    const b = await api("GET", "admin/backups");
    pane.innerHTML = `<h3>Резервні копії</h3><div class="kv"><span>Розклад</span><b>${esc(b.schedule)}</b><span>Зберігати локально</span><b>${b.keep} останніх</b><span>Хмара (S3)</span><b>${b.s3 ? "налаштовано" : "не налаштовано"}</b><span>Webhook / WebDAV</span><b>${b.webhook ? "налаштовано" : "не налаштовано"}</b><span>Остання копія</span><b>${fmtWhen(b.last && Date.parse(b.last))}${b.remote && b.remote.length ? " → " + esc(b.remote.join(", ")) : ""}</b></div>
      ${b.lastError ? `<p class="auth-err">Остання відправка у хмару не вдалася: ${esc(b.lastError)}</p>` : ""}
      ${!b.s3 && !b.webhook ? `<p class="hint">Копії зараз лежать лише на цьому сервері. Щоб зберігати їх у хмарі, задайте <code>S3_ENDPOINT</code>, <code>S3_BUCKET</code>, <code>S3_ACCESS_KEY</code>, <code>S3_SECRET_KEY</code> у <code>.env</code> (див. README).</p>` : ""}
      <div><button class="btn primary" id="bkRun">Зробити копію зараз</button></div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Файл</th><th>Розмір</th><th>Коли</th><th></th></tr></thead><tbody>${b.backups.map(x => `<tr><td><code>${esc(x.name)}</code></td><td>${Math.round(x.size / 1024)} КБ</td><td>${fmtWhen(Date.parse(x.at))}</td><td class="tr"><a class="btn" href="api/admin/backups/${encodeURIComponent(x.name)}" download>Завантажити</a></td></tr>`).join("") || '<tr><td colspan="4" class="hint">Копій ще немає</td></tr>'}</tbody></table></div>`;
    $("#bkRun", pane).addEventListener("click", sBusy($("#bkRun", pane), async () => { try{ const r = await api("POST", "admin/backups", {}); toast(r.errors && r.errors.length ? "Копію створено, але відправка не вдалася" : "Копію створено"); openSettings("backup"); }catch(e){ sErr(e); } }));
  },
  async digest(pane){
    const d = await api("GET", "admin/digest");
    const days = ["Неділя", "Понеділок", "Вівторок", "Середа", "Четвер", "П'ятниця", "Субота"];
    const ch = d.channels;
    pane.innerHTML = `<h3>Щотижневий дайджест</h3><p class="hint">Підсумок тижня: що змінилося в схемах, нові коментарі, відкриті питання та задачі з прострочкою. Надсилається в Telegram, на пошту або у webhook (налаштовуються в <code>.env</code>).</p>
      <div class="kv"><span>Telegram</span><b>${ch.telegram ? "підключено" : "не налаштовано"}</b><span>Пошта (SMTP)</span><b>${ch.email ? "підключено" : "не налаштовано"}</b><span>Webhook</span><b>${ch.webhook ? "підключено" : "не налаштовано"}</b></div>
      <div class="form row4"><label class="chk"><input type="checkbox" id="dgOn" ${d.enabled ? "checked" : ""}> Надсилати щотижня</label><select class="fld" id="dgDay">${days.map((n, i) => `<option value="${i}" ${d.day === i ? "selected" : ""}>${n}</option>`).join("")}</select><select class="fld" id="dgHour">${Array.from({length:24}, (_, i) => `<option value="${i}" ${d.hour === i ? "selected" : ""}>${String(i).padStart(2, "0")}:00</option>`).join("")}</select><button class="btn primary" id="dgSave">Зберегти</button></div>
      <div class="row-btns"><button class="btn" id="dgSend" ${ch.telegram || ch.email || ch.webhook ? "" : "disabled"}>Надіслати зараз</button></div>
      <label class="lbl">Попередній перегляд</label><pre class="pre">${esc(d.preview)}</pre>`;
    $("#dgSave", pane).addEventListener("click", async () => { try{ await api("PATCH", "admin/digest", {enabled:$("#dgOn", pane).checked, day:+$("#dgDay", pane).value, hour:+$("#dgHour", pane).value}); toast("Збережено"); }catch(e){ sErr(e); } });
    $("#dgSend", pane).addEventListener("click", sBusy($("#dgSend", pane), async () => { try{ const r = await api("POST", "admin/digest/send", {}); toast(r.errors && r.errors.length ? "Не вдалося: " + r.errors.join("; ") : "Дайджест надіслано"); }catch(e){ sErr(e); } }));
  },
  async integr(pane){
    const s = await api("GET", "admin/settings");
    const row = (n, ok, t) => `<span>${n}</span><b class="${ok ? "ok" : ""}">${esc(t)}</b>`;
    pane.innerHTML = `<h3>Інтеграції</h3><p class="hint">Ключі й паролі задаються у файлі <code>.env</code> на сервері та не показуються в браузері. Тут лише стан.</p><div class="kv">
      ${row("Версія сервера", true, s.version)}${row("Публічна адреса", !!s.publicUrl, s.publicUrl || "не задано (PUBLIC_URL)")}
      ${row("Помічник Claude", s.ai.enabled, s.ai.enabled ? "увімкнено · " + s.ai.model : s.ai.reason)}
      ${row("Вхід через Google/SSO", s.oidc.enabled, s.oidc.enabled ? s.oidc.title + (s.oidc.domain ? " · домен " + s.oidc.domain : "") + " · роль " + ROLE_NAMES[s.oidc.role] : "не налаштовано (OIDC_*)")}
      ${row("Резервні копії в хмару", s.backup.s3 || s.backup.webhook, s.backup.s3 ? "S3" : s.backup.webhook ? "webhook" : "не налаштовано")}
      ${row("HTTPS", s.secure, s.secure ? "так" : "ні: увімкніть HTTPS перед зовнішнім доступом")}
      ${row("Користувачів / проєктів", true, s.users + " / " + s.projects)}</div>`;
  },
  async audit(pane){
    const r = await api("GET", "admin/audit?limit=300");
    pane.innerHTML = `<h3>Журнал дій</h3><p class="hint">Усі зміни й входи, у тому числі дії агентів за токенами. Останні ${r.entries.length}.</p><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Час</th><th>Хто</th><th>Дія</th><th>Код</th></tr></thead><tbody>${r.entries.map(e => `<tr><td>${fmtWhen(Date.parse(e.t))}</td><td>${esc(String(e.who || "—").split(":").slice(2).join(":") || e.who)}</td><td>${esc([e.ev, e.m, e.p].filter(Boolean).join(" "))}</td><td>${esc(e.s || "")}</td></tr>`).join("") || '<tr><td colspan="4" class="hint">Порожньо</td></tr>'}</tbody></table></div>`;
  },
  async data(pane){
    pane.innerHTML = `<h3>Експорт усього</h3><p class="hint">Повний файл усіх проєктів (JSON). Його можна імпортувати в інший сервер.</p><div><a class="btn" href="api/admin/export" download="studio-export.json">Завантажити експорт</a></div>
      <h3>Імпорт проєктів</h3><p class="hint">Файл експорту з цього або іншого сервера, або з версії студії в claude.ai (розділ «Перенесення на сервер»).</p>
      <div class="row-btns"><select class="fld" id="imMode" style="width:auto"><option value="skip">Пропускати наявні проєкти</option><option value="overwrite">Перезаписувати наявні</option></select><button class="btn primary" id="imGo">Обрати файл…</button></div>
      <h3>Відновлення з резервної копії</h3><p class="hint danger-t">Замінює ВСІ дані сервера вмістом копії (перед цим автоматично створюється поточна копія). Файл <code>studio-….json.gz</code>.</p><div><button class="btn danger" id="rsGo">Відновити з файлу…</button></div>`;
    $("#imGo", pane).addEventListener("click", async () => {
      const f = await pickFile(".json,application/json"); if(!f) return;
      let j; try{ j = JSON.parse(f.data); }catch(e){ toast("Це не JSON-файл"); return; }
      try{ const r = await api("POST", "admin/import?mode=" + $("#imMode", pane).value, j); toast(`Імпортовано проєктів: ${r.projects}, пропущено: ${r.skipped}${r.replaced ? `, перезаписано: ${r.replaced}` : ""}${r.droppedEdges ? `, стрілок без блоків відкинуто: ${r.droppedEdges}` : ""}`); }catch(e){ sErr(e); }
    });
    $("#rsGo", pane).addEventListener("click", async () => {
      const f = await pickFile(".gz,.json,application/gzip", false); if(!f) return;
      if(!confirm("Замінити всі дані сервера вмістом файлу " + f.name + "?")) return;
      try{ await api("POST", "admin/restore", f.data, {raw:true, type:"application/octet-stream"}); toast("Відновлено. Оновлюю сторінку…"); setTimeout(() => location.reload(), 1200); }catch(e){ sErr(e); }
    });
  }
});

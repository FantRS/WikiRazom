/* ===================== налаштування: перенесення даних із claude.ai на сервер (лише збірка claude.ai) ===================== */
Object.assign(SETTINGS_TABS, {
  async transfer(pane){
    pane.innerHTML = `<h3>Одна копія даних замість двох</h3><p class="hint">Версія в claude.ai і власний сервер мають окремі бази, і між собою вони не синхронізуються: claude.ai не дозволяє сторінці звертатися до сторонніх серверів. Тому основною копією вважайте сервер, а сюди переносьте дані файлом.</p>
      <ol class="steps"><li>Натисніть «Зберегти всі проєкти» — отримаєте файл <code>studio-export.json</code>.</li><li>На сервері: Налаштування → «Імпорт і відновлення» → «Обрати файл».</li><li>Далі працюйте вже на сервері. Зворотний імпорт (з сервера сюди) — кнопка нижче.</li></ol>
      <div class="row-btns"><button class="btn primary" id="trOut">Зберегти всі проєкти у файл</button><button class="btn" id="trIn">Завантажити файл експорту сюди…</button></div><p class="hint" id="trMsg"></p>`;
    const msg = t => { $("#trMsg", pane).textContent = t; };
    $("#trOut", pane).addEventListener("click", sBusy($("#trOut", pane), async () => {
      msg("Збираю дані…");
      const projects = {}, kinds = PROJECT_COLS.filter(k => k !== "files" && k !== "filedata");
      const ps = await col("projects").get();
      for(const p of ps.docs){
        const pack = {project:p.data()};
        await Promise.all(kinds.map(async k => { const sn = await col(`projects/${p.id}/${k}`).get().catch(() => ({docs:[]})); pack[k] = Object.fromEntries(sn.docs.map(d => [d.id, d.data()])); }));
        const fl = await col(`projects/${p.id}/files`).get().catch(() => ({docs:[]})); pack.files = {};
        for(const fd of fl.docs){ const meta = {...fd.data()}, data = await loadFileData(p.id, {id:fd.id, ...meta}).catch(() => ""); if(data){ delete meta.chunks; pack.files[fd.id] = {...meta, data}; } }
        projects[p.id] = pack;
      }
      const tp = await col("templates").get().catch(() => ({docs:[]}));
      const bundle = {kind:"studio-export", version:2, createdAt:new Date().toISOString(), projects, templates:Object.fromEntries(tp.docs.map(d => [d.id, d.data()]))};
      msg(`Готово: проєктів ${ps.docs.length}.`);
      await saveFile("studio-export.json", JSON.stringify(bundle));
    }));
    $("#trIn", pane).addEventListener("click", async () => {
      if(S.ro){ toast("У вас доступ лише на перегляд"); return; }
      const f = await pickFile(".json,application/json"); if(!f) return;
      let j; try{ j = JSON.parse(f.data); }catch(e){ msg("Це не JSON-файл"); return; }
      if(!j || !j.projects || typeof j.projects !== "object"){ msg("Це не файл експорту Студії схем"); return; }
      /* Проєкти пишуться по одному: спершу блоки, потім стрілки й решта, документ проєкту — останнім (у claude.ai проєкт з'являється
         лише повним; на сервері він потрібен першим, тож там — одним пакетом). Відхилений запис — частково записаний проєкт видаляємо */
      const KINDS = PROJECT_COLS.filter(k => k !== "files" && k !== "filedata"), isO = v => v && typeof v === "object" && !Array.isArray(v);
      const todo = Object.entries(j.projects).filter(([pid, pack]) => isO(pack) && isO(pack.project) && !S.projects.has(pid) && SEG_RE.test(pid));
      if(!todo.length){ msg("Нових проєктів немає: усі вже є тут."); return; }
      const opsOf = (pid, pack) => KINDS.map(k => Object.entries(isO(pack[k]) ? pack[k] : {}).filter(([id, d]) => SEG_RE.test(id) && isO(d)).map(([id, d]) => ({op:"set", col:`projects/${pid}/${k}`, id, data:d})));
      const nameOf = pack => "«" + String(pack.project.name || "Проєкт") + "»";
      let plan = todo, skipped = [];
      if(!SELF){
        // claude.ai вміщує до 5000 документів на всі проєкти разом: рахуємо, що вже є, і що потрібно (із запасом 200)
        msg("Рахую місце у сховищі…");
        let used = 0;
        try{ const ps = await col("projects").get(); used = ps.size + (await col("templates").get().catch(() => ({size:0}))).size;
          for(const p of ps.docs) used += (await Promise.all(PROJECT_COLS.map(c => col(`projects/${p.id}/${c}`).get()))).reduce((a, sn) => a + sn.size, 0); } // колекції проєкту — разом, а не по одній
        catch(e){ msg("Не вдалося перевірити місце у сховищі: " + ((e && e.message) || e)); return; }
        let free = Math.max(0, DB_LIMITS.docs - 200 - used); const need0 = todo.reduce((s, [pid, pack]) => s + 1 + opsOf(pid, pack).reduce((a, x) => a + x.length, 0), 0);
        plan = []; for(const t of todo){ const n = 1 + opsOf(t[0], t[1]).reduce((a, x) => a + x.length, 0); if(n <= free){ plan.push(t); free -= n; } else skipped.push(t); }
        if(!plan.length){ msg(`Не вистачає місця: потрібно ${need0} документів, вільно ${Math.max(0, DB_LIMITS.docs - 200 - used)}. Нічого не імпортовано. Видаліть непотрібні проєкти з кошика або працюйте з цими проєктами на власному сервері.`); return; }
        if(skipped.length && !confirm(`Усі проєкти не вмістяться у сховище claude.ai (до 5000 документів).\n\nІмпортувати: ${plan.map(t => nameOf(t[1])).join(", ")}\nПропустити: ${skipped.map(t => nameOf(t[1])).join(", ")}\n\nПродовжити?`)){ msg("Імпорт скасовано."); return; }
      }
      const done = [], failed = []; let files = 0;
      for(const [pid, pack] of plan){ PURGED.delete(pid); // проєкт, остаточно видалений у цій вкладці, імпорт свідомо повертає
        msg(`Імпортую ${nameOf(pack)} (${done.length + failed.length + 1} з ${plan.length})…`);
        if(isO(pack.files)) files += Object.keys(pack.files).length;
        const [nodes, edges, ...rest] = opsOf(pid, pack), proj = {op:"set", col:"projects", id:pid, data:pack.project};
        let errs = [];
        if(SELF) errs = await writeTracked([proj, ...nodes, ...edges, ...rest.flat()], "pnew/" + pid);
        else for(const part of [nodes, [...edges, ...rest.flat()], [proj]]){ errs = await writeTracked(part); if(errs.length) break; }
        if(!errs.length){ done.push(nameOf(pack)); continue; }
        failed.push(nameOf(pack) + ": " + String(errs[0].message || errs[0].code || "помилка").slice(0, 80));
        // частково записаний проєкт прибираємо: краще повторити імпорт, ніж мати схему без частини стрілок
        if(SELF) writeTracked([{op:"delete", col:"projects", id:pid}], "pnew/" + pid); else writeTracked([...nodes, ...edges, ...rest.flat(), proj].map(o => ({op:"delete", col:o.col, id:o.id})));
      }
      msg([done.length ? `Імпортовано: ${done.join(", ")}.` : "", failed.length ? `Не вдалося (частину записів сховище відхилило, недописане видалено): ${failed.join("; ")}.` : "",
        skipped.length ? `Пропущено через ліміт сховища: ${skipped.map(t => nameOf(t[1])).join(", ")}.` : "", todo.length < Object.keys(j.projects).length ? "Наявні проєкти пропущено." : "",
        files ? `Вкладення (${files}) не переносяться — додайте їх повторно.` : ""].filter(Boolean).join(" "));
    });
  }
});

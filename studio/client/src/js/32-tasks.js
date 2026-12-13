/* ===================== tasks ===================== */
/* nid — блок або масив блоків («Задача для всіх»: та сама задача на кожен вибраний блок, одним записом) */
function taskDialog(nid){
  const ids = Array.isArray(nid) ? nid.filter(id => S.nodes.has(id)) : null;
  if(ids && ids.length > 1){
    if(S.ro) return; const ns = ids.map(id => S.nodes.get(id)), who0 = ns.every(n => (n.who || "") === (ns[0].who || "")) ? ns[0].who || "" : "";
    const roles = rolesOf(proj()).map(r => r.name);
    openModal(`<div class="dlg" role="dialog" aria-label="Задача для всіх"><div class="dlg-h"><h2>Задача для ${plural(ids.length, "блока", "блоків", "блоків")}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
      <div class="dlg-b"><p class="hint">Однакова задача з'явиться на кожному вибраному блоці. Наявні задачі буде замінено.</p>
        <label class="lbl" for="tkWho">Відповідальний</label><input class="fld" id="tkWho" list="tkRoles" value="${esc(who0)}" placeholder="Ім'я або роль"><datalist id="tkRoles">${roles.map(r => `<option value="${esc(r)}">`).join("")}</datalist>
        <label class="lbl" for="tkDue">Дедлайн</label><input class="fld" id="tkDue" type="date"></div>
      <div class="dlg-f"><button class="btn" data-close>Скасувати</button><button class="btn primary" id="tkGo">Зберегти</button></div></div>`, m => {
      $("#tkWho", m).focus();
      $("#tkGo", m).addEventListener("click", () => { const task = {who:$("#tkWho", m).value.trim(), due:$("#tkDue", m).value, done:false}; closeModal(); patchSel({task}, ids); toast("Задачу додано на " + plural(ids.length, "блок", "блоки", "блоків")); });
    });
    return;
  }
  if(ids) nid = ids[0];
  if(S.ro) return; const n = S.nodes.get(nid); if(!n) return; const t = n.task || {};
  const roles = rolesOf(proj()).map(r => r.name);
  openModal(`<div class="dlg" role="dialog" aria-label="Задача"><div class="dlg-h"><h2>${n.task ? "Задача" : "Зробити задачею"}</h2><button class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
    <div class="dlg-b"><p class="hint">${esc(firstLine(n.text).slice(0, 140))}</p>
      <label class="lbl" for="tkWho">Відповідальний</label><input class="fld" id="tkWho" list="tkRoles" value="${esc(t.who || n.who || "")}" placeholder="Ім'я або роль"><datalist id="tkRoles">${roles.map(r => `<option value="${esc(r)}">`).join("")}</datalist>
      <label class="lbl" for="tkDue">Дедлайн</label><input class="fld" id="tkDue" type="date" value="${esc(t.due || "")}">
      <label class="hint" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="tkDone" ${t.done ? "checked" : ""}> Виконано</label></div>
    <div class="dlg-f">${n.task ? `<button class="btn danger" id="tkDel" style="margin-right:auto">Прибрати задачу</button>` : ""}<button class="btn" data-close>Скасувати</button><button class="btn primary" id="tkGo">Зберегти</button></div></div>`, m => {
    $("#tkWho", m).focus();
    $("#tkGo", m).addEventListener("click", () => { const task = {who:$("#tkWho", m).value.trim(), due:$("#tkDue", m).value, done:$("#tkDone", m).checked}; closeModal(); commit([{k:"n", id:nid, data:{...S.nodes.get(nid), task}}]); renderInspector(true); toast(task.done ? "Задачу позначено виконаною" : "Задачу збережено"); });
    const del = $("#tkDel", m); if(del) del.addEventListener("click", () => { closeModal(); const d = {...S.nodes.get(nid)}; delete d.task; commit([{k:"n", id:nid, data:d}]); renderInspector(true); });
  });
}

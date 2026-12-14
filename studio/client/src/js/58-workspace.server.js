/* У спільній збірці сесію і доступ до просторів перевіряє вікі. */
function mountWikiWorkspace(){
  document.documentElement.classList.add("wiki-studio");
  applyTheme(currentTheme());
  window.addEventListener("storage", ev => {
    if(ev.key === "mantine-color-scheme-value") applyTheme(currentTheme());
  });
  let previousWidth = 0;
  new ResizeObserver(entries => {
    const width = entries[0].contentRect.width;
    if(!width) return;
    if(S.pid && S.fitted && S.nodes.size && !S.drag && !S.editing && !S.present &&
       (previousWidth === 0 || Math.abs(previousWidth-width) > 100)){
      const b = bbox(S.nodes.keys());
      const x = b && b.x*S.view.k+S.view.x;
      if(b && (x>width-40 || x+b.w*S.view.k<40 || (width<=860 && previousWidth>860))) fit(false,null,true);
    }
    previousWidth = width;
  }).observe(svg);
  S.inspOpen = false;
  $("#eInsp").setAttribute("aria-pressed", "false");
  $("#eHome").dataset.tip = "Усі схеми";
  $("#home h1").textContent = "Студія схем";
  $("#hSearch").placeholder = "Знайти схему";
  $("#hSearch").setAttribute("aria-label", "Знайти схему");
  $("#hBrand").lastChild.textContent = "WikiRazom";
  $("#hBrand").addEventListener("click", () => location.assign("/"));
  const origin = document.referrer ? new URL(document.referrer) : null;
  const back = origin && origin.origin === location.origin && /^\/(s|p)\/[^/]+$/.test(origin.pathname)
    ? origin.pathname : (/^\/(s|p)\/[a-zA-Z0-9_-]+$/.test(history.state?.wikiBack) ? history.state.wikiBack : "/");
  for(const a of $$(".wiki-back")){
    a.href = back;
    a.textContent = back.startsWith("/p/") ? "До статті" : back.startsWith("/s/") ? "До простору" : "До вікі";
    a.setAttribute("aria-label", a.textContent);
    a.classList.remove("hide-sm");
    a.addEventListener("click", async ev => {
      if(ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      flushEdits();
      const before = WRITE_ERRORS.length;
      for(let n=0; n<40 && pending; n++) await new Promise(done => setTimeout(done,100));
      if(pending || WRITE_ERRORS.length !== before){
        toast("Не всі зміни збережені. Перевірте з’єднання перед виходом.");
        return;
      }
      location.assign(back);
    });
  }
  const button = document.createElement("button");
  button.className = "btn primary";
  button.hidden = true;
  button.innerHTML = ic("plus") + "Нова схема";
  $(".home-tools").append(button);
  const fetchSpaces = async () => {
    const response = await fetch("/api/spaces", {cache:"no-store"});
    if(!response.ok) throw Error();
    return (await response.json()).filter(s => ["edit","admin"].includes(s.level) && !s.archivedAt);
  };
  fetchSpaces().then(items => {
    if(!items.length) return;
    button.hidden = false;
    button.addEventListener("click", () => {
      openModal(`<form class="dlg" id="wikiCreate">
        <div class="dlg-h"><h2>Нова схема</h2><button type="button" class="ib" data-close aria-label="Закрити">${ic("x")}</button></div>
        <div class="dlg-b"><label>Назва<input class="fld" name="title" maxlength="120" placeholder="Наприклад, Погодження відпустки" required autofocus></label>
        <label>Простір<select class="fld" name="space">${items.map(s => `<option value="${esc(s.id)}" ${back === "/s/"+s.key ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
        <p class="hint">Доступ до схеми визначають права простору.</p><div role="alert"></div></div>
        <div class="dlg-f"><button type="button" class="btn" data-close>Скасувати</button><button class="btn primary" type="submit">Створити й відкрити</button></div></form>`, el => {
        const form = $("#wikiCreate",el);
        const submit = $(".primary",form);
        form.onsubmit = async ev => {
          ev.preventDefault();
          const name = form.elements.namedItem("title").value.trim();
          if(!name || submit.disabled) return;
          submit.disabled = true;
          try {
            const id = form.elements.namedItem("space").value;
            const response = await fetch("/api/spaces/"+encodeURIComponent(id)+"/diagrams",{
              method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name})
            });
            if(!response.ok) throw Error();
            const diagram = await response.json();
            if(form.isConnected){ closeModal(); history.pushState({wikiBack:back}, "", "/studio/#p-"+encodeURIComponent(diagram.id)); location.reload(); }
          } catch {
            submit.disabled = false;
            $("[role=alert]",form).textContent = "Не вдалося створити схему. Перевірте доступ до простору.";
          }
        };
      });
    });
  }).catch(() => { button.hidden = true; });
}

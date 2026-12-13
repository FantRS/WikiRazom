/* ===================== dock ===================== */
function renderDock(){
  $("#dock").innerHTML = `
    <button class="ib" id="dSel" data-tip="Вибір · V" data-tip-pos="top" aria-pressed="true">${ic("pointer")}</button>
    <button class="ib" id="dHand" data-tip="Рука (переміщення) · H або пробіл" data-tip-pos="top" aria-pressed="false">${ic("hand")}</button>
    <span class="vsep"></span>
    <button class="ib edit-only" id="dUndo" data-tip="${macKeys("Скасувати · Ctrl Z")}" data-tip-pos="top">${ic("undo")}</button>
    <button class="ib edit-only hide-sm" id="dRedo" data-tip="${macKeys("Повторити · Ctrl Shift Z")}" data-tip-pos="top">${ic("redo")}</button>
    <button class="ib edit-only" id="dLayout" aria-haspopup="menu" aria-expanded="false" data-tip="Упорядкувати · Shift L" data-tip-pos="top">${ic("layout")}</button>
    <span class="vsep edit-only"></span>
    <button class="ib hide-sm" id="dOut" data-tip="Зменшити · −" data-tip-pos="top">${ic("minus")}</button>
    <button class="zoomv" id="zoomv" aria-haspopup="menu" aria-expanded="false" aria-label="Масштаб 100%" data-tip="Масштаб" data-tip-pos="top">100%</button>
    <button class="ib hide-sm" id="dIn" data-tip="Збільшити · +" data-tip-pos="top">${ic("plus")}</button>
    <button class="ib" id="dFit" data-tip="Показати все · Shift 1" data-tip-pos="top">${ic("fit")}</button>
    <span class="vsep"></span>
    <button class="ib" id="dFilter" aria-haspopup="menu" aria-expanded="false" data-tip="Фільтри та фокус" data-tip-pos="top" aria-pressed="false">${ic("filter")}</button>
    <button class="ib" id="dCheck" data-tip="Перевірка схеми" data-tip-pos="top" aria-pressed="false">${ic("i_check")}<span class="badge" hidden></span></button>
    <button class="ib" id="dPresent" data-tip="Презентація" data-tip-pos="top">${ic("play")}</button>
    <button class="ib hide-sm" id="dMini" data-tip="Мінікарта" data-tip-pos="top" aria-pressed="false">${ic("map")}</button>`;
  $("#dSel").onclick = () => setTool("select"); $("#dHand").onclick = () => setTool("hand");
  $("#dUndo").onclick = undo; $("#dRedo").onclick = redo;
  $("#dLayout").onclick = ev => layoutMenu(ev.currentTarget);
  $("#dOut").onclick = () => zoomAt(1/1.2); $("#dIn").onclick = () => zoomAt(1.2); $("#dFit").onclick = () => fit(false);
  $("#zoomv").onclick = ev => showMenu(ev.currentTarget, [{mh:"Масштаб"}, ...[.25, .5, .75, 1, 1.5, 2].map(k => ({label:Math.round(k*100) + "%", key:k === 1 ? "Shift 0" : null, on:Math.abs(S.view.k - k) < .01, act:() => setZoom(k)})), {sep:true}, {icon:"fit", label:"Показати все", key:"Shift 1", act:() => fit(false)}, {label:"До виділеного", key:"Shift 2", act:() => S.sel.size && fit(false, S.sel)}]);
  $("#dFilter").onclick = ev => filterMenu(ev.currentTarget);
  $("#dPresent").onclick = () => startPresent();
  $("#dCheck").onclick = () => S.vOpen ? closeValidate() : openValidate(); updateValidateBadge();
  $("#dMini").onclick = () => { S.miniOn = !S.miniOn; $("#mini").hidden = !S.miniOn; $("#dMini").setAttribute("aria-pressed", String(S.miniOn)); drawMini(); };
  updateDock();
}
function updateDock(){ const u = $("#dUndo"), r = $("#dRedo"); if(u) u.disabled = !S.undo.length; if(r) r.disabled = !S.redo.length; }
function setTool(t){ S.tool = t; svg.classList.toggle("pan", t === "hand"); $("#dSel")?.setAttribute("aria-pressed", String(t === "select")); $("#dHand")?.setAttribute("aria-pressed", String(t === "hand")); }

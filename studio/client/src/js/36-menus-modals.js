/* ===================== menus & modals ===================== */
const menu = $("#menu");
/* меню — role=menu: стрілки ↑ ↓ Home End, Esc і Tab закривають і повертають фокус на кнопку, з якої меню відкрили */
function showMenu(anchor, items){
  const opener = anchor && anchor.getBoundingClientRect ? anchor : document.activeElement;
  if(!menu.hidden && menu._opener && menu._opener !== opener) menu._opener.setAttribute && menu._opener.hasAttribute("aria-expanded") && menu._opener.setAttribute("aria-expanded", "false");
  if(!anchor) anchor = {clientX:innerWidth / 2 - 110, clientY:64};
  const radio = items.some(it => it && "on" in it && !it.sep && !it.mh);
  menu.setAttribute("role", "menu"); menu.removeAttribute("aria-label");
  { const l = (opener && opener.getAttribute && (opener.getAttribute("aria-label") || (opener.dataset && opener.dataset.tip ? opener.dataset.tip.split(" · ")[0] : ""))) || (items.find(it => it.mh) || {}).mh; if(l) menu.setAttribute("aria-label", l); }
  menu.innerHTML = items.map((it, i) => it.sep ? `<hr role="separator">` : it.mh ? `<div class="mh" role="presentation">${esc(it.mh)}</div>` : `<button class="mi${it.danger ? " danger" : ""}${it.on ? " on" : ""}" data-i="${i}" tabindex="-1" role="${radio && "on" in it ? `menuitemradio" aria-checked="${!!it.on}` : "menuitem"}">${it.dot ? `<span class="dot-sw" style="background:var(--k-${safeCol(it.dot)}-f);border-color:var(--k-${safeCol(it.dot)}-s)"></span>` : it.icon ? ic(it.icon, "sm") : ""}<span>${esc(it.label)}</span>${it.key ? `<span class="kbd" aria-hidden="true">${esc(macKeys(it.key))}</span>` : ""}</button>`).join("");
  // до розміщення: помилка нижче не лишить меню «мертвим»; вибір з клавіатури (detail 0) повертає фокус на кнопку-джерело, мишею — ні (інакше гарячі клавіші «застрягли» б на кнопці)
  $$(".mi", menu).forEach(b => b.addEventListener("click", ev => { const it = items[+b.dataset.i]; closeMenu(ev.detail === 0); it.act && it.act(); }));
  menu._opener = opener && opener !== document.body ? opener : null;
  if(menu._opener && menu._opener.setAttribute && anchor.getBoundingClientRect){ if(!menu._opener.hasAttribute("aria-haspopup")) menu._opener.setAttribute("aria-haspopup", "menu"); menu._opener.setAttribute("aria-expanded", "true"); }
  menu.hidden = false;
  let x, y;
  if(anchor.getBoundingClientRect){ const r = anchor.getBoundingClientRect(); x = r.left; y = r.bottom + 6; }
  else { x = anchor.clientX; y = anchor.clientY; }
  const mw_ = menu.offsetWidth, mh = menu.offsetHeight;
  x = clamp(x, 8, innerWidth - mw_ - 8); if(y + mh > innerHeight - 8) y = Math.max(8, (anchor.getBoundingClientRect ? anchor.getBoundingClientRect().top - mh - 6 : y - mh));
  menu.style.left = x + "px"; menu.style.top = y + "px";
  const f = $(".mi.on", menu) || $(".mi", menu); if(f) f.focus({preventScroll:true});
}
/* закрити меню; restore — повернути фокус туди, звідки меню відкрили (Esc, Tab, вибір з клавіатури) */
function closeMenu(restore){
  const o = menu._opener; menu._opener = null;
  if(o && o.hasAttribute && o.hasAttribute("aria-expanded")) o.setAttribute("aria-expanded", "false");
  if(menu.hidden) return;
  const had = menu.contains(document.activeElement); menu.hidden = true;
  if(restore && had && o && o.isConnected && o.focus) try{ o.focus({preventScroll:true}); }catch(e){ /* елемент уже не може отримати фокус */ }
}
menu.addEventListener("keydown", ev => {
  const its = $$(".mi", menu).filter(b => !b.disabled), i = its.indexOf(document.activeElement);
  const to = j => { const b = its[(j + its.length) % its.length]; if(b) b.focus({preventScroll:true}); };
  if(ev.key === "ArrowDown"){ to(i + 1); } else if(ev.key === "ArrowUp"){ to(i < 0 ? -1 : i - 1); } else if(ev.key === "Home"){ to(0); } else if(ev.key === "End"){ to(-1); }
  else if(ev.key === "Escape" || ev.key === "Tab"){ closeMenu(true); }
  else return;
  ev.preventDefault(); ev.stopPropagation();
});
// фокус пішов за межі меню (Tab, клік у поле) — меню закривається, щоб воно не «з'їдало» гарячі клавіші
menu.addEventListener("focusout", ev => { if(!menu.hidden && ev.relatedTarget && !menu.contains(ev.relatedTarget)) closeMenu(false); });
document.addEventListener("pointerdown", ev => { if(!menu.hidden && !menu.contains(ev.target)) closeMenu(false); }, true);
/* модальні вікна: фокус переходить у вікно, Tab не виходить за його межі (решта сторінки — inert), після закриття — назад на кнопку, що його відкрила */
const modal = $("#modal"); let modalOpener = null;
const focusables = root => $$('button,[href],input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"])', root).filter(el => !el.disabled && !el.closest("[hidden],[inert]") && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
function openModal(html, onMount){
  if(modal.hidden){ const a = document.activeElement; modalOpener = a && a !== document.body && !modal.contains(a) ? a : null; }
  closeMenu(); modal.innerHTML = html; modal.hidden = false;
  const app = $("#app"); if(app) app.inert = true;
  const dlg = $(".dlg", modal);
  if(dlg){ dlg.setAttribute("aria-modal", "true"); if(!dlg.getAttribute("role")) dlg.setAttribute("role", "dialog");
    const h = $(".dlg-h h2, h2", dlg); if(h){ if(!h.id) h.id = "dlgT" + Math.random().toString(36).slice(2, 7); dlg.setAttribute("aria-labelledby", h.id); } }
  $$("[data-close]", modal).forEach(b => b.addEventListener("click", closeModal)); onMount && onMount(modal);
  if(!modal.hidden && !modal.contains(document.activeElement)){
    const vis = focusables(modal), t = vis.find(el => el.matches("[autofocus]")) || vis.find(el => el.matches("input,textarea,select")) || $$(".dlg-f .btn.primary", modal).find(b => vis.includes(b));
    if(t) t.focus(); else if(dlg){ dlg.tabIndex = -1; dlg.focus(); }
  }
}
function closeModal(){
  modal.hidden = true; modal.innerHTML = "";
  const app = $("#app"); if(app) app.inert = false;
  const o = modalOpener; modalOpener = null;
  if(o && o.isConnected && o.focus && !o.closest("[hidden]")) try{ o.focus({preventScroll:true}); }catch(e){ /* елемент уже не може отримати фокус */ }
}
modal.addEventListener("pointerdown", ev => { if(ev.target === modal) closeModal(); });
modal.addEventListener("keydown", ev => {
  if(ev.key !== "Tab") return;
  const f = focusables(modal); if(!f.length){ ev.preventDefault(); return; }
  const i = f.indexOf(document.activeElement);
  if(ev.shiftKey && i <= 0){ ev.preventDefault(); f[f.length - 1].focus(); }
  else if(!ev.shiftKey && (i === f.length - 1 || i < 0)){ ev.preventDefault(); f[0].focus(); }
});

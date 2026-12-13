/* ===================== routing ===================== */
function currentHash(){ return (location.hash || "").replace(/^#/, ""); }
function go(pid){
  const h = pid ? "p-" + pid : "home";
  try{ if(currentHash() !== h) history.pushState(null, "", "#" + h); }catch(e){ /* історія недоступна (sandbox) — адреса не зміниться */ }
  route(h);
}
function route(h){
  if(!DB) return;
  h = h ?? currentHash();
  if(h.startsWith("p-") && h.length > 2){ const [pid, nid] = h.slice(2).split("~"); S.pendingNode = nid || null; openProject(pid); if(nid && S.loaded.n) focusPending(); }
  else showHome();
}
window.addEventListener("popstate", () => route());
window.addEventListener("hashchange", () => route());

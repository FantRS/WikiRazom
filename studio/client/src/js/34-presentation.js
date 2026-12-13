/* ===================== presentation ===================== */
function presentOrder(){
  const p = proj() || {}; const had = p.numbering; p.numbering = true; numKey = null; computeNumbers(); const nums = S.nums; p.numbering = had; numKey = null; computeNumbers();
  return [...nums.entries()].sort((a,b) => a[1] - b[1]).map(([id]) => id);
}
function startPresent(){
  if(S.present) return; // повторне натискання не повинно затерти збережений стан панелі
  if(S.editing) finishEdit();
  const order = presentOrder(); if(!order.length){ toast("Немає кроків для презентації"); return; }
  S.present = {order, i:0, insp:S.inspOpen, view:{...S.view}}; document.body.classList.add("presenting"); $("#pal").hidden = true; if(S.inspOpen) toggleInsp(false);
  // повний екран — якщо дозволено (у вбудованому фреймі може бути заборонено: тоді просто без нього)
  try{ const r = document.documentElement.requestFullscreen && !document.fullscreenElement ? document.documentElement.requestFullscreen() : null; if(r && r.then) r.then(() => { if(S.present) S.present.fs = true; else if(document.fullscreenElement) document.exitFullscreen().catch(() => {}); }, () => {}); }catch(e){ /* повноекранний режим недоступний */ }
  const kb = document.activeElement === $("#dPresent"); selectOnly([]); presentGo();
  if(kb || focusLost()){ const n = $("#prN"); if(n) n.focus({preventScroll:true}); } // док сховано: фокус — на «Далі»
}
function presentGo(){
  const P0 = S.present; if(!P0) return;
  // крок могли видалити під час презентації: пропускаємо його, а не «зависаємо»
  P0.order = P0.order.filter(x => S.nodes.has(x)); if(!P0.order.length){ stopPresent(); return; }
  P0.i = Math.min(P0.i, P0.order.length - 1);
  const id = P0.order[P0.i]; const n = S.nodes.get(id);
  const nbr = new Set([id]); for(const e of S.edges.values()){ if(e.from === id) nbr.add(e.to); if(e.to === id && e.style === "dotted") nbr.add(e.from); if(e.from === id && e.style === "dotted") nbr.add(e.to); }
  S.focusSet = nbr; S.presentId = id; centerOn(id); render();
  const last = P0.i === P0.order.length - 1;
  setBanner("present", `<b>Крок ${P0.i + 1} з ${P0.order.length}</b><span class="pr-t">${esc(firstLine(n.text).slice(0, 60))}</span>`, [
    {id:"prP", cls:"ib", aria:"Назад", tip:"Назад · ←", html:ic("back"), act:() => presentStep(-1)},
    {id:"prN", cls:"ib", aria:last ? "Завершити" : "Далі", tip:last ? "Завершити" : "Далі · →", html:ic(last ? "check" : "fwd"), act:() => presentStep(1)},
    {id:"prX", cls:"btn ghost", label:"Вийти", act:stopPresent}]);
  if(S.nroom) try{ S.nroom.presence({present:{id, i:P0.i, n:P0.order.length}}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
}
function presentStep(d){ const P0 = S.present; if(!P0) return; const ni = P0.i + d; if(ni >= P0.order.length){ stopPresent(); return; } P0.i = Math.max(0, ni); presentGo(); }
function stopPresent(){
  const hadInsp = S.present && S.present.insp;
  if(!S.present) return;
  const {view, fs} = S.present;
  const inBan = $("#banner") && $("#banner").contains(document.activeElement);
  S.present = null; if(hadInsp) toggleInsp(true); S.presentId = null; S.focusSet = null; document.body.classList.remove("presenting"); $("#pal").hidden = false; hideBanner("present"); updateFilterBtn(); render();
  if(inBan || focusLost()){ const d = $("#dPresent"); if(d) d.focus({preventScroll:true}); } // фокус з кнопок презентації — назад на «Презентацію», а не на початок сторінки
  if(view) animateView(view); // повертаємо вигляд, з якого почали
  if(fs && document.fullscreenElement) try{ document.exitFullscreen().catch(() => {}); }catch(e){ /* повноекранний режим недоступний */ }
  if(S.nroom) try{ S.nroom.presence({present:null}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
}
// вихід із повного екрана (Esc у браузері) завершує й презентацію
document.addEventListener("fullscreenchange", () => { if(!document.fullscreenElement && S.present && S.present.fs){ S.present.fs = false; stopPresent(); } });
function checkFollow(){
  if(S.present) return;
  const host = S.peers.find(p => !p.isMe && p.presence && p.presence.present && typeof p.presence.present.id === "string");
  if(!host){ if(S.following){ S.following = null; S.focusSet = null; hideBanner("follow"); render(); } else if(S.followOffer){ S.followOffer = null; hideBanner("follow"); } return; }
  const pr = S.prof[host.by] || {}, name = pr.name || "Учасник", st = host.presence.present;
  if(S.following === host.peer){
    if(S.lastFollow !== st.id){
      S.lastFollow = st.id;
      // крок ведучого може бути на іншому аркуші: переходимо туди, а не затемнюємо весь свій аркуш
      const sn = S.allNodes.get(st.id), sh = sn ? (sn.sheet || "") : (host.presence.sh || "");
      if(sh !== (S.sheet || "") && sheetList().some(x => x.id === sh)) switchSheet(sh);
      S.focusSet = S.nodes.has(st.id) ? new Set([st.id]) : null; if(S.nodes.has(st.id)) centerOn(st.id); render();
    }
    setBanner("follow", `Ви стежите за презентацією: <b>${esc(name)}</b> · крок ${st.i + 1} з ${st.n}`, [{label:"Не стежити", act:() => { S.following = null; S.focusSet = null; S.dismissFollow = host.peer; hideBanner("follow"); render(); }}]);
  } else if(S.dismissFollow !== host.peer){
    S.followOffer = host.peer;
    setBanner("follow", `<b>${esc(name)}</b> веде презентацію`, [
      {cls:"btn primary", label:"Стежити", act:() => { S.following = host.peer; S.lastFollow = null; checkFollow(); }},
      {cls:"btn ghost", label:"Ні", act:() => { S.dismissFollow = host.peer; S.followOffer = null; hideBanner("follow"); }}]);
  }
}

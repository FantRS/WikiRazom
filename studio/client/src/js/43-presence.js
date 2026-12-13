/* ===================== presence ===================== */
async function joinRoom(pid){
  if(!ROOM) return;
  try{
    // на власному сервері кімната = точний id проєкту (сервер перевіряє доступ саме до нього); у claude.ai назви кімнат обмежені
    const name = SELF ? "p-" + pid : ("p-" + pid.toLowerCase().replace(/[^a-z0-9_.-]/g, "-")).slice(0, 48);
    const r = await ROOM.join(name); if(S.pid !== pid){ r.leave(); return; }
    S.nroom = r;
    // курсори учасників малюються лише в шарі накладок (раз на кадр); профілі й аватари — лише коли змінився склад учасників
    let ov = 0, sig = null;
    S.unsubs.push(() => cancelAnimationFrame(ov));
    S.unsubs.push(r.onPeers(ch => {
      S.peers = ch.peers.filter(p => p.kind === "viewer");
      const sg = S.peers.map(p => (p.by || p.peer) + (p.isMe ? "*" : "") + (p.presence && p.presence.agent ? "a" : "")).sort().join(",");
      if(sg !== sig){ sig = sg; resolvePeers(); }
      if(!ov) ov = requestAnimationFrame(() => { ov = 0; if(S.pid === pid) renderOverlay(); });
      checkFollow(); checkPeerView();
    }, () => {}));
  }catch(e){ /* кімната недоступна — працюємо без присутності */ }
}
async function resolvePeers(){
  const ids = [...new Set(S.peers.map(p => p.by).filter(Boolean))];
  if(USER && ids.length){ try{ S.prof = {...S.prof, ...(await USER.profiles(ids))}; }catch(e){ /* профілі недоступні — покажемо без них */ } if(S.pid) renderOverlay(); }
  const others = [], seen = new Set();
  for(const p of S.peers){ const key = p.by || p.peer; if(seen.has(key)) continue; seen.add(key); others.push(p); }
  const av = $("#eAvatars");
  // кожен аватар — кнопка з іменем, що відкриває меню «Перейти / Стежити / Зібрати всіх до мене»; агент — лише зображення; група — «Зараз у проєкті: N»
  av.innerHTML = others.length > 1 ? others.slice(0, 6).map(p => { const pr = S.prof[p.by] || {}; const nm = (pr.name || "Учасник") + (p.isMe ? " (ви)" : ""), key = esc(p.by || p.peer);
    if(p.presence && p.presence.agent) return `<span role="img" aria-label="${esc(nm)} (агент)" title="${esc(nm)}" style="background:#ede9fe">🤖</span>`;
    return `<button class="av-b" type="button" data-av="${key}" aria-label="${esc(nm)}" aria-haspopup="menu" aria-expanded="false" title="${esc(nm)}">${pr.avatarUrl ? `<img src="${esc(pr.avatarUrl)}" alt="" style="border-color:${esc(pr.color || "var(--surface)")}">` : `<span>${esc((pr.name || "У").slice(0,1))}</span>`}</button>`; }).join("") + (others.length > 6 ? `<span role="img" aria-label="${esc(plural(others.length - 6, "інший учасник", "інші учасники", "інших учасників"))}">+${others.length - 6}</span>` : "") : "";
  av.setAttribute("aria-label", "Зараз у проєкті: " + others.length);
  $$("[data-av]", av).forEach(b => b.addEventListener("click", () => avatarMenu(b, b.dataset.av)));
}
/* ---- дії з аватаром: перейти до учасника, стежити за його переглядом, зібрати всіх до себе ----
   Присутність: sh — аркуш, x/y — курсор, vx/vy/vk — центр видимої частини (світові координати) і масштаб, summon — «Зібрати всіх до мене» (час) */
const peerOf = key => S.peers.filter(p => !p.sameTab && (p.by || p.peer) === key).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
const peerName = p => (S.prof[p.by] || {}).name || (p.presence && p.presence.name) || "Учасник";
function avatarMenu(btn, key){
  const p = peerOf(key), items = [];
  if(p) items.push({mh:peerName(p)}, {icon:"target", label:"Перейти до учасника", act:() => gotoPeer(p)}, {icon:"open", label:S.followPeer === p.peer ? "Не стежити" : "Стежити за переглядом", act:() => S.followPeer === p.peer ? stopFollowPeer() : followPeer(p.peer)}, {sep:true});
  items.push({icon:"user", label:S.summon ? "Більше не збирати всіх" : "Зібрати всіх до мене", act:toggleSummon});
  showMenu(btn, items);
}
/* аркуш і точка учасника: курсор, якщо він на тому ж аркуші, інакше центр його перегляду */
function peerView(p){
  const pr = p && p.presence; if(!pr) return null; const ok = v => typeof v === "number" && isFinite(v);
  const sh = typeof pr.sh === "string" && sheetList().some(s => s.id === pr.sh) ? pr.sh : "";
  return {sh, at:ok(pr.vx) && ok(pr.vy) ? [pr.vx, pr.vy] : ok(pr.x) && ok(pr.y) ? [pr.x, pr.y] : null, cur:ok(pr.x) && ok(pr.y) ? [pr.x, pr.y] : null, k:ok(pr.vk) ? clamp(pr.vk, KMIN, KMAX) : null};
}
function gotoPeer(p, instant){
  const v = peerView(p); if(!v){ toast("Учасник ще не відкрив схему"); return; }
  if(v.sh !== (S.sheet || "")) switchSheet(v.sh);
  const at = instant ? v.at : v.cur || v.at; if(!at) return;
  const r = svg.getBoundingClientRect(), k = (instant ? v.k : null) || S.view.k, t = {k, x:r.width/2 - at[0]*k, y:r.height/2 - at[1]*k};
  if(instant){ stopViewAnim(); S.view = t; viewChanged(); } else animateView(t);
}
function followPeer(peer){ S.followPeer = peer; S.dismissSummon = null; hideBanner("fview"); checkPeerView(); }
function stopFollowPeer(){ if(!S.followPeer) return; const p = S.peers.find(x => x.peer === S.followPeer); S.followPeer = null; if(p && p.presence && p.presence.summon) S.dismissSummon = p.peer + ":" + p.presence.summon; hideBanner("fview"); }
function toggleSummon(){ S.summon = !S.summon; if(S.nroom) try{ S.nroom.presence({summon:S.summon ? Date.now() : null}); }catch(e){ /* кімнату вже закрито — присутність не критична */ } toast(S.summon ? "Учасникам запропоновано стежити за вашим переглядом" : "Більше не збираєте учасників"); }
/* після кожної зміни присутності: стежимо — повторюємо аркуш і перегляд; хтось «збирає всіх» — банер із пропозицією стежити */
function checkPeerView(){
  if(S.followPeer){
    const p = S.peers.find(x => x.peer === S.followPeer);
    if(!p){ S.followPeer = null; hideBanner("fview"); toast("Учасник вийшов: стеження припинено"); return; }
    const v = peerView(p), sig = v && [v.sh, v.at, v.k].join("|");
    if(sig !== S.lastPeerView){ S.lastPeerView = sig; gotoPeer(p, true); }
    setBanner("fview", `Ви стежите за переглядом: <b>${esc(peerName(p))}</b> · Esc — припинити`, [{label:"Не стежити", act:stopFollowPeer}]);
    return;
  }
  const host = S.peers.find(p => !p.sameTab && p.presence && typeof p.presence.summon === "number");
  if(!host){ if(BAN.has("fview")) hideBanner("fview"); return; }
  if(S.dismissSummon === host.peer + ":" + host.presence.summon) return;
  setBanner("fview", `<b>${esc(peerName(host))}</b> збирає всіх до себе`, [{cls:"btn primary", label:"Стежити", act:() => followPeer(host.peer)}, {cls:"btn ghost", label:"Ні", act:() => { S.dismissSummon = host.peer + ":" + host.presence.summon; hideBanner("fview"); }}]);
}
/* свій перегляд — у присутність (не частіше 5 разів на секунду): за ним можуть стежити інші */
function publishView(){
  if(!S.nroom || publishView.t) return;
  publishView.t = setTimeout(() => { publishView.t = 0; if(!S.nroom || !S.pid) return; const r = svg.getBoundingClientRect(), k = S.view.k, v = {vx:Math.round((r.width/2 - S.view.x)/k), vy:Math.round((r.height/2 - S.view.y)/k), vk:+k.toFixed(3), sh:S.sheet || ""}, sg = JSON.stringify(v);
    if(sg !== publishView.last){ publishView.last = sg; try{ S.nroom.presence(v); }catch(e){ /* кімнату вже закрито — присутність не критична */ } } }, 200);
}

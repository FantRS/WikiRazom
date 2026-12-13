/* ===================== selection ===================== */
function selectOnly(ids, edge){
  const had = S.sel.size || S.selEdge;
  S.sel = new Set(ids || []); S.selEdge = edge || null;
  // телефон: виділення знято — нижній аркуш властивостей закривається (якщо його не відкрито окремо для огляду проєкту)
  if(had && !S.sel.size && !S.selEdge && S.inspOpen && !S.inspPinned && !S.present && PHONE_MQ.matches){ S.inspOpen = false; insp.style.height = ""; $("#eInsp").setAttribute("aria-pressed", "false"); }
  render(); renderInspector(true);
  if(S.nroom) try{ S.nroom.presence({sel:[...S.sel].slice(0,8)}); }catch(e){ /* кімнату вже закрито — присутність не критична */ }
}
function selectAll(){ selectOnly([...S.nodes.keys()]); }

/* ===================== mentions ===================== */
function mentionBox(inp, ment){
  let box = null;
  const close = () => { if(box){ box.remove(); box = null; } };
  inp.addEventListener("input", async () => {
    const before = inp.value.slice(0, inp.selectionStart); const m = before.match(/(^|\s)@([^\s@]{0,30})$/);
    if(!m || !USER || !USER.search){ close(); return; }
    let hits = []; try{ hits = await USER.search(m[2]); }catch(e){ /* профілі недоступні — покажемо без них */ }
    if(!hits.length){ close(); return; }
    if(!box){ box = document.createElement("div"); box.className = "menu"; document.body.appendChild(box); }
    box.innerHTML = `<div class="mh">Згадати колегу</div>` + hits.slice(0, 6).map((h, i) => `<button class="mi" data-mi="${i}">${h.avatarUrl ? `<img src="${esc(h.avatarUrl)}" alt="" style="width:20px;height:20px;border-radius:50%">` : ic("user","sm")}<span></span></button>`).join("");
    $$("[data-mi]", box).forEach((b, i) => { b.querySelector("span").textContent = hits[i].name || "Колега"; b.addEventListener("mousedown", ev => { ev.preventDefault(); const h = hits[i]; const name = h.name || "Колега"; ment.set(name, h.id); const start = before.length - m[2].length - 1; inp.value = inp.value.slice(0, start) + "@" + name + " " + inp.value.slice(inp.selectionStart); inp.focus(); close(); }); });
    const r = inp.getBoundingClientRect(); box.hidden = false; box.style.left = r.left + "px"; box.style.top = Math.max(8, r.top - box.offsetHeight - 6) + "px";
  });
  inp.addEventListener("blur", () => setTimeout(close, 150));
  inp.addEventListener("keydown", ev => { if(ev.key === "Escape" && box){ ev.stopPropagation(); ev.preventDefault(); close(); } });
}

/* ===================== onboarding tour ===================== */
let tourEnd = null, tourBox = null;
function endTour(){ if(tourEnd) tourEnd(); }
const tourOpen = () => !!(tourEnd && tourBox && tourBox.isConnected);
function startTour(force){
  try{ if(!force && localStorage.getItem("studio-tour-done")) return; }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ }
  if(tourOpen() || $("#editor").hidden || (!modal.hidden && !force)) return; // не поверх діалогу і не на сторінці проєктів
  const steps = [
    ["#pal", "Фігури", "Перетягніть фігуру на полотно або натисніть клавішу 1–9. З клавіатури: Tab до фігури й Enter. Клавіша / відкриває швидкий пошук."],
    ["#svg", "Полотно", "Двічі клікніть по порожньому місцю, щоб додати крок. Наведіть на блок — з'являться «+», щоб продовжити схему. Enter редагує текст виділеного блока, стрілки його посувають."],
    ["#dock", "Нижня панель", "Масштаб, упорядкування схеми, фільтри, фокус і режим презентації."],
    ["#eInsp", "Панель властивостей", "Текст, відповідальний, статус, опис, коментарі та підсхеми виділеного блока."],
    ["#eHelp", "Підказки", "Усі гарячі клавіші тут. Тур можна пройти знову з цього ж вікна."]
  ];
  let i = 0; const ring = document.createElement("div"), box = document.createElement("div");
  // вікно туру — діалог із назвою кроку; фокус — на «Далі», після завершення — туди, де був
  ring.className = "tour-ring"; box.className = "tour"; box.setAttribute("role", "dialog"); box.setAttribute("aria-labelledby", "tourT"); box.setAttribute("aria-describedby", "tourD"); document.body.append(ring, box);
  const back = document.activeElement;
  const end = () => { const had = box.contains(document.activeElement); ring.remove(); box.remove(); tourEnd = null; try{ localStorage.setItem("studio-tour-done", "1"); }catch(e){ /* сховище браузера недоступне (приватне вікно) — працюємо без нього */ } if(had || focusLost()) try{ (back && back.isConnected && back !== document.body ? back : svg).focus({preventScroll:true}); }catch(e){ /* елемент уже не може отримати фокус */ } };
  tourEnd = end; tourBox = box;
  const show = () => {
    const [sel, t, d] = steps[i]; const el = $(sel); if(!el || !el.offsetParent){ if(++i < steps.length) return show(); return end(); }
    let r = el.getBoundingClientRect(); if(sel === "#svg") r = {left:r.left + r.width*.3, top:r.top + r.height*.3, width:r.width*.4, height:r.height*.35, right:r.left + r.width*.7, bottom:r.top + r.height*.65};
    Object.assign(ring.style, {left:r.left - 6 + "px", top:r.top - 6 + "px", width:r.width + 12 + "px", height:r.height + 12 + "px"});
    box.innerHTML = `<b id="tourT">${t}</b><span id="tourD">${d}</span><div class="tf"><span>${i + 1} з ${steps.length}</span><div><button class="ts">Пропустити</button> <button class="tn">${i === steps.length - 1 ? "Готово" : "Далі"}</button></div></div>`;
    const bw = 300, bh = box.offsetHeight || 150;
    let x = r.right + 16, y = r.top; if(x + bw > innerWidth - 12){ x = Math.max(12, r.left - bw - 16); } if(x < 12 || (r.width > innerWidth*.5)){ x = clamp(r.left + r.width/2 - bw/2, 12, innerWidth - bw - 12); y = r.top - bh - 16 < 12 ? r.bottom + 16 : r.top - bh - 16; }
    box.style.left = x + "px"; box.style.top = clamp(y, 12, innerHeight - bh - 12) + "px";
    box.querySelector(".tn").onclick = () => { if(++i < steps.length) show(); else end(); };
    box.querySelector(".ts").onclick = end;
    box.querySelector(".tn").focus({preventScroll:true});
  };
  box.addEventListener("keydown", ev => { if(ev.key !== "Tab") return; const b = $$("button", box), j = b.indexOf(document.activeElement); ev.preventDefault(); b[(j + (ev.shiftKey ? -1 : 1) + b.length) % b.length].focus(); });
  show();
}

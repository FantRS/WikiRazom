/* ===================== state ===================== */
/* Усі поля S оголошено тут (рівень застосунку) або в projectState() (07-editor-open-close.js: скидаються при закритті проєкту).
   Збірка (build.js) зупиняється, якщо код звертається до S.<поле>, якого немає в жодному зі списків. */
const S = {
  // проєкти й домашня сторінка
  projects:new Map(), projLoaded:false, purging:new Set(), templates:null, homeQ:"", homeSort:"recent", homeView:"all", trashWarned:null,
  // користувач і права
  me:null, role:null, ro:false, prof:{},
  // вигляд і інструменти (переживають перехід між проєктами)
  view:{x:0,y:0,k:1}, tool:"select", space:false, inspOpen:true, inspPinned:false, itab:null, showResolved:false, snapOn:true, miniOn:false, guides:[], frame:0, perf:null, ver:0,
  // буфер обміну (можна копіювати з проєкту в проєкт)
  clip:null, clipMark:null, clipPlain:null, pasteN:0, lastPtr:null,
  // перехід за посиланням на блок (задається до openProject), тур
  pendingNode:null, tourTried:false,
  ...projectState()
};
const proj = () => S.projects.get(S.pid);

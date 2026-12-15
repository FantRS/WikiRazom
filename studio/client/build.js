#!/usr/bin/env node
/*
 * Збірка студії з модулів у один HTML-файл.
 *   node build.js            зібрати обидві цілі (dist/artifact.html, dist/index.html)
 *   node build.js server     лише для власного сервера
 *   node build.js claude     лише для claude.ai (без обгортки <html>)
 * Прапорці: --no-minify (не стискати, навіть якщо esbuild встановлено), --url=<адреса артефакту> (ARTIFACT_URL у посиланнях claude.ai).
 * Модулі *.server.js потрапляють лише в збірку сервера, *.claude.js — лише в збірку claude.ai.
 * Збірка зупиняється (код 1), якщо: два модулі оголошують одне ім'я верхнього рівня; у тексті модуля є </script або <!--;
 * токен __AGENT_DOCS__ не один або не в 45-settings.js; код не розбирається (vm.Script); S.<поле> не оголошене в 04-state.js / projectState().
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const SRC = path.join(__dirname, "src");
const OUT = path.join(__dirname, "dist");
const DEFAULT_ARTIFACT_URL = "https://claude.ai/artifact/44mjsKwuoVF5WiDG7FYB65";

const args = process.argv.slice(2), flag = n => args.some(a => a === "--" + n);
const opt = n => { const i = args.findIndex(a => a === "--" + n || a.startsWith("--" + n + "=")); if(i < 0) return null; return args[i].includes("=") ? args[i].slice(args[i].indexOf("=") + 1) : args[i + 1]; };
const ARTIFACT_URL = opt("url") || process.env.STUDIO_ARTIFACT_URL || DEFAULT_ARTIFACT_URL;

const read = f => fs.readFileSync(path.join(SRC, f), "utf8").replace(/\s+$/, "") + "\n";
const ALL = fs.readdirSync(path.join(SRC, "js")).filter(f => f.endsWith(".js")).sort();
const filesFor = target => ALL.filter(f => !(target === "claude" && f.endsWith(".server.js")) && !(target === "server" && f.endsWith(".claude.js")));

function fail(msg){ const e = new Error(msg); e.buildError = true; throw e; }

// спільний з сервером код (розбір Mermaid): у робочій теці — server/lib, в архіві — ../lib поруч із client/
const SHARED = ["mermaid-core.js"].map(f => {
  const p = [path.join(__dirname, "server", "lib", f), path.join(__dirname, "..", "lib", f)].find(x => fs.existsSync(x));
  if(!p) fail("Не знайдено спільний модуль " + f);
  return {name:"shared/" + f, text:fs.readFileSync(p, "utf8").replace(/^"use strict";\n/, "").replace(/^module\.exports\s*=.*$/m, "")};
});
const modules = target => [...SHARED, ...filesFor(target).map(f => ({name:f, text:fs.readFileSync(path.join(SRC, "js", f), "utf8")}))];

/* ---------- розбір без парсера: рядки, шаблони, коментарі й регулярні вирази замінюються пробілами (довжина та сама) ---------- */
const KW_BEFORE_RE = new Set(["return", "typeof", "case", "in", "of", "new", "delete", "void", "throw", "else", "do", "instanceof", "yield", "await"]);
function blank(src){
  const out = src.split(""); let i = 0; const n = src.length; const stack = []; // stack: глибина фігурних дужок усередині ${…} шаблону
  let prev = ""; // попередній значущий токен (для розпізнавання регулярних виразів)
  const wipe = (a, b) => { for(let k = a; k < b; k++) if(out[k] !== "\n") out[k] = " "; };
  const tmpl = () => { // i вказує на символ після ` або після } що закрив ${
    while(i < n){
      const c = src[i];
      if(c === "\\"){ wipe(i, i + 2); i += 2; continue; }
      if(c === "`"){ i++; prev = "`"; return; }
      if(c === "$" && src[i + 1] === "{"){ i += 2; stack.push(0); prev = "{"; return; }
      wipe(i, i + 1); i++;
    }
  };
  while(i < n){
    const c = src[i], d = src[i + 1];
    if(c === "/" && d === "/"){ const e = src.indexOf("\n", i); const end = e < 0 ? n : e; wipe(i, end); i = end; continue; }
    if(c === "/" && d === "*"){ const e = src.indexOf("*/", i + 2); const end = e < 0 ? n : e + 2; wipe(i, end); i = end; continue; }
    if(c === "'" || c === '"'){ let j = i + 1; while(j < n && src[j] !== c && src[j] !== "\n"){ if(src[j] === "\\") j++; j++; } wipe(i + 1, j); i = j + 1; prev = "str"; continue; }
    if(c === "`"){ i++; tmpl(); continue; }
    if(c === "{"){ if(stack.length) stack[stack.length - 1]++; i++; prev = "{"; continue; }
    if(c === "}"){ if(stack.length){ if(stack[stack.length - 1] === 0){ stack.pop(); i++; tmpl(); continue; } stack[stack.length - 1]--; } i++; prev = "}"; continue; }
    if(c === "/"){
      const isRe = !prev || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || KW_BEFORE_RE.has(prev);
      if(isRe){ let j = i + 1, cls = false; while(j < n && src[j] !== "\n"){ const x = src[j]; if(x === "\\"){ j += 2; continue; } if(x === "[") cls = true; else if(x === "]") cls = false; else if(x === "/" && !cls) break; j++; } wipe(i + 1, j); i = j + 1; while(i < n && /[a-z]/i.test(src[i])) i++; prev = "re"; continue; }
      i++; prev = "/"; continue;
    }
    if(/\s/.test(c)){ i++; continue; }
    if(/[\w$]/.test(c)){ let j = i; while(j < n && /[\w$]/.test(src[j])) j++; prev = src.slice(i, j); i = j; continue; }
    prev = c; i++;
  }
  return out.join("");
}
/* імена верхнього рівня модуля: function/class/const/let/var на глибині 0 */
function topNames(text){
  const s = blank(text), names = []; let depth = 0;
  for(let i = 0; i < s.length; i++){
    const c = s[i];
    if(c === "{" || c === "(" || c === "[") { depth++; continue; }
    if(c === "}" || c === ")" || c === "]") { depth--; continue; }
    if(depth || !/[a-z]/.test(c) || (i && /[\w$.]/.test(s[i - 1]))) continue;
    const m = /^(?:async\s+)?(function\*?|class|const|let|var)\s+/.exec(s.slice(i, i + 40)); if(!m){ while(i < s.length && /[\w$]/.test(s[i + 1])) i++; continue; }
    let j = i + m[0].length;
    if(m[1] === "function" || m[1] === "function*" || m[1] === "class"){ const id = /^[\w$]+/.exec(s.slice(j)); if(id) names.push(id[0]); i = j; continue; }
    // список оголошень: ім'я [= вираз] , ім'я … до ; або кінця рядка поза дужками
    for(;;){
      while(/\s/.test(s[j])) j++;
      if(s[j] === "{" || s[j] === "["){ // деструктурування: імена без «:» після них
        let dd = 0, k = j; for(; k < s.length; k++){ if("{[(".includes(s[k])) dd++; else if("}])".includes(s[k]) && --dd === 0) break; }
        const pat = s.slice(j + 1, k); for(const mm of pat.matchAll(/(?:^|[,{[\s.])([A-Za-z_$][\w$]*)\s*(?=[,}\]=]|$)/g)) names.push(mm[1]); j = k + 1;
      } else { const id = /^[\w$]+/.exec(s.slice(j)); if(!id) break; names.push(id[0]); j += id[0].length; }
      // пропускаємо ініціалізатор
      let dd = 0;
      for(; j < s.length; j++){
        const x = s[j];
        if("{[(".includes(x)) dd++; else if("}])".includes(x)) dd--;
        else if(!dd && (x === "," || x === ";")) break;
        else if(!dd && x === "\n"){ const before = s.slice(0, j).trimEnd(), after = s.slice(j).trimStart(); if(!/[=+\-*/%&|^!?:,.(<>[{]$/.test(before) && !/^[.?:,+\-*/%&|^)\]}=<>]/.test(after) && !/^(?:in|of|instanceof)\b/.test(after)) break; }
      }
      if(s[j] === ","){ j++; continue; }
      break;
    }
    i = j;
  }
  return names;
}
/* ключі верхнього рівня об'єктного літерала, що починається з s[at] === "{" */
function literalKeys(s, at){
  const keys = []; let depth = 0;
  const key = from => { const re = /\s*([A-Za-z_$][\w$]*)\s*[:,}(]/y; re.lastIndex = from; const m = re.exec(s); if(m) keys.push(m[1]); };
  for(let i = at; i < s.length; i++){
    const c = s[i];
    if("{[(".includes(c)){ depth++; if(c === "{" && depth === 1) key(i + 1); continue; }
    if("}])".includes(c)){ if(--depth === 0) break; continue; }
    if(c === "," && depth === 1) key(i + 1);
  }
  return keys;
}

/* ---------- перевірки модулів ---------- */
function checkModules(mods, target){
  const errs = [];
  for(const m of mods){
    if(/<\/script/i.test(m.text)) errs.push(`${m.name}: містить «</script» — браузер закриє тег <script> посеред коду (пишіть "<\\/script")`);
    if(m.text.includes("<!--")) errs.push(`${m.name}: містить «<!--» — у вбудованому <script> це ламає розбір (пишіть "<!" + "--")`);
  }
  const tok = mods.flatMap(m => m.text.split("__AGENT_DOCS__").length > 1 ? Array(m.text.split("__AGENT_DOCS__").length - 1).fill(m.name) : []);
  if(tok.length !== 1 || tok[0] !== "45-settings.js") errs.push(`Токен __AGENT_DOCS__ має бути рівно один і в 45-settings.js; знайдено: ${tok.length ? tok.join(", ") : "жодного"}`);
  const owner = new Map([["TARGET", "build.js"], ["ARTIFACT_URL", "build.js"]]);
  for(const m of mods) for(const nm of new Set(topNames(m.text))){
    if(owner.has(nm)) errs.push(`Ім'я «${nm}» оголошене двічі на верхньому рівні: ${owner.get(nm)} і ${m.name}`);
    else owner.set(nm, m.name);
  }
  // S.<поле>: кожне поле має бути оголошене в S (04-state.js) або в projectState() (07-editor-open-close.js)
  const st = mods.find(m => m.name === "04-state.js"), oc = mods.find(m => m.name === "07-editor-open-close.js");
  if(st && oc){
    const sb = blank(st.text), ob = blank(oc.text), si = sb.search(/\bconst S = \{/), pi = ob.search(/function projectState\(\)\{\s*return \{/);
    if(si < 0 || pi < 0) errs.push("Не знайдено оголошення S (04-state.js) або projectState() (07-editor-open-close.js)");
    else {
      const declared = new Set([...literalKeys(sb, sb.indexOf("{", si)), ...literalKeys(ob, ob.indexOf("{", ob.indexOf("return {", pi)))]);
      const used = new Map();
      for(const m of mods){ const b = blank(m.text); for(const mm of b.matchAll(/(?<![\w$.])S\.([A-Za-z_$][\w$]*)/g)) if(!used.has(mm[1])) used.set(mm[1], m.name); }
      for(const [k, f] of used) if(!declared.has(k)) errs.push(`S.${k} (${f}) не оголошене ні в S (04-state.js), ні в projectState() (07-editor-open-close.js)`);
    }
  }
  if(errs.length) fail(`Збірка «${target}» зупинена:\n  - ` + errs.join("\n  - "));
}

function findEsbuild(){
  const dirs = [__dirname, path.join(__dirname, "server"), path.join(__dirname, "..")];
  try{ dirs.push(require("child_process").execSync("npm root -g", {stdio:["ignore", "pipe", "ignore"]}).toString().trim()); }catch(e){ /* npm недоступний — шукаємо лише локально */ }
  for(const d of dirs){ try{ return require(require.resolve("esbuild", {paths:[d]})); }catch(e){ /* немає в цій теці */ } }
  return null;
}
const ESB = flag("no-minify") ? null : findEsbuild();

function docsFor(target){
  const docs = fs.readFileSync(path.join(__dirname, "agent-docs.md"), "utf8");
  if(target === "server") return docs;
  // claude.ai: лише опис формату блоків і стрілок (точки доступу сервера тут не потрібні)
  const at = docs.indexOf("## Блок"); if(at < 0) fail("agent-docs.md: немає розділу «## Блок…»");
  return docs.slice(at).replace(/\n## Інші точки доступу[\s\S]*$/, "");
}

function script(target, {minify = !!ESB} = {}){
  const mods = modules(target);
  checkModules(mods, target);
  const body = mods.map(m => `/* ---- ${m.name.replace(/^shared\//, "shared: ")} ---- */\n` + m.text).join("\n").replace("__AGENT_DOCS__", () => JSON.stringify(docsFor(target)).replace(/</g, "\\u003c"));
  let js = `(function(){\n"use strict";\nconst TARGET = ${JSON.stringify(target)};\nconst ARTIFACT_URL = ${JSON.stringify(ARTIFACT_URL).replace(/</g, "\\u003c")};\n${body}\n})();`;
  const compile = (code, what) => { try{ new vm.Script(code, {filename:`${target}${what}.js`}); }catch(e){ fail(`Збірка «${target}»${what}: код не розбирається — ${e.message}\n${(e.stack || "").split("\n").slice(0, 3).join("\n")}`); } };
  if(target==="server") js=require("./localize.cjs").studioScript(js,read("body.html")+read("head.html"));
  compile(js, "");
  if(minify && ESB){
    js = ESB.transformSync(js, {minify:true, charset:"utf8", target:"es2020", legalComments:"none"}).code.replace(/\s+$/, "").replace(/\uFFFD/g, "\\ufffd"); // charset:utf8 розкриває \ufffd у літерал — повертаємо екранування
    compile(js, " (стиснений)");
  }
  // остаточний код (з підставленими ARTIFACT_URL і документацією, стиснений чи ні) не може закривати <script> чи відкривати коментар HTML
  if(/<\/script/i.test(js) || js.includes("<!--")) fail(`Збірка «${target}»${minify && ESB ? " після стискання" : ""} містить </script або <!--`);
  return js;
}

function build(target, opts){
  // dagre (автовкладка) не вбудовується тегом: студія підвантажує його сама, коли він знадобиться (loadDagre у 24-auto-layout.js)
  const inner = `${read("head.html")}<style>\n${read("styles.css")}</style>\n\n${read("body.html")}\n<script>\n${script(target, opts)}\n</script>\n`;
  if(target === "claude"){
    fs.writeFileSync(path.join(OUT, "artifact.html"), inner);
    return Buffer.byteLength(inner);
  }
  const favicon = '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22%3E%3Crect width=%2224%22 height=%2224%22 rx=%226%22 fill=%22%23101828%22/%3E%3Crect x=%224%22 y=%224.5%22 width=%227%22 height=%225%22 rx=%221.4%22 fill=%22%232dc8b0%22/%3E%3Crect x=%2213%22 y=%2214.5%22 width=%227%22 height=%225%22 rx=%221.4%22 fill=%22%23fff%22/%3E%3C/svg%3E">';
  const reset = "<style>:root{color-scheme:light}html,body{margin:0}body{font:14px system-ui,sans-serif;background:#f5f6f8}img{max-width:100%}[hidden]{display:none!important}</style>";
  // <title>, стилі й розмітка мають бути в <head>/<body>: розкладаємо по першому </style> (кінець стилів із head.html/styles.css)
  const cut = inner.indexOf("</style>\n");
  if(cut < 0) fail("Не знайдено «</style>» після стилів: перевірте src/head.html і src/styles.css");
  const head = inner.slice(0, cut + 9), rest = inner.slice(cut + 9);
  const full = `<!doctype html>\n<html lang="uk">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n${favicon}\n${reset}\n${head}</head>\n<body>\n${rest}</body>\n</html>\n`;
  fs.writeFileSync(path.join(OUT, "index.html"), full);
  const pub = [path.join(__dirname, "server", "public"), path.join(__dirname, "..", "public")].find(d => fs.existsSync(d));
  if(pub) fs.copyFileSync(path.join(OUT, "index.html"), path.join(pub, "index.html"));
  return Buffer.byteLength(full);
}

module.exports = {script, modules, filesFor, topNames, blank, ALL};
if(require.main === module){
  try{
    fs.mkdirSync(OUT, {recursive:true});
    const want = args.find(a => !a.startsWith("--") && a !== ARTIFACT_URL);
    if(want && !["claude", "server"].includes(want)) fail(`Невідома ціль «${want}»: claude або server`);
    if(!ESB && !flag("no-minify")) console.log("esbuild не встановлено — збираю без стискання (npm i у теці студії, щоб стискати)");
    for(const t of want ? [want] : ["claude", "server"]) console.log(t, build(t), "байт" + (ESB ? " (стиснено)" : ""));
  }catch(e){ console.error(e.buildError ? e.message : e); process.exit(1); }
}

#!/usr/bin/env node
/*
 * ESLint над зібраним клієнтом (усі модулі обох цілей в одній IIFE, як їх бачить браузер):
 * no-undef, no-unused-vars, no-func-assign, no-redeclare, no-const-assign, no-dupe-keys …
 * Глобальні імена браузера беремо з Chromium (Playwright), бо пакета globals поруч з ESLint може не бути.
 *   node tests/lint.js            перевірка (код 1, якщо є зауваження)
 */
"use strict";
const path = require("path"), fs = require("fs"), cp = require("child_process");
const ROOT = path.join(__dirname, ".."), CLIENT = fs.existsSync(path.join(ROOT, "build.js")) ? ROOT : path.join(ROOT, "client");
const B = require(path.join(CLIENT, "build.js"));
const groot = cp.execSync("npm root -g").toString().trim();
const req = n => { try{ return require(n); }catch(e){ return require(path.join(groot, n)); } };

(async () => {
  const {ESLint} = req("eslint");
  // браузерні глобальні імена: усе, що є у window свіжої сторінки Chromium
  const {chromium} = req("playwright");
  const br = await chromium.launch(); const pg = await br.newPage();
  const names = await pg.evaluate(() => { const s = new Set(); for(let o = window; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for(const k of Object.getOwnPropertyNames(o)) s.add(k); return [...s]; });
  await br.close();
  const globals = Object.fromEntries(names.filter(n => /^[A-Za-z_$][\w$]*$/.test(n)).map(n => [n, "readonly"]));
  Object.assign(globals, {dagre:"readonly"}); // підвантажується на вимогу (loadDagre)
  // одна IIFE з усіма модулями (і *.server.js, і *.claude.js): невикористане в обох збірках ім'я — справді мертвий код
  const seen = new Set(), mods = [];
  for(const t of ["server", "claude"]) for(const m of B.modules(t)) if(!seen.has(m.name)){ seen.add(m.name); mods.push(m); }
  mods.sort((a, b) => (a.name.startsWith("shared/") ? "" : a.name) < (b.name.startsWith("shared/") ? "" : b.name) ? -1 : 1);
  let line = 4; const map = [];
  const body = mods.map(m => { map.push([line + 1, m.name]); const s = `/* ---- ${m.name} ---- */\n` + m.text.replace("__AGENT_DOCS__", '""'); line += s.split("\n").length; return s; }).join("\n");
  const code = `(function(){\n"use strict";\nconst TARGET = "server";\nconst ARTIFACT_URL = "";\n${body}\n})();\n`;
  const eslint = new ESLint({cwd:CLIENT, overrideConfigFile:true, overrideConfig:[{languageOptions:{ecmaVersion:2022, sourceType:"script", globals},
    rules:{"no-undef":"error", "no-unused-vars":["error", {vars:"all", args:"none", caughtErrors:"none"}], "no-func-assign":"error", "no-redeclare":"error", "no-const-assign":"error",
      "no-dupe-keys":"error", "no-duplicate-case":"error", "no-unreachable":"error", "no-self-assign":"error", "no-dupe-else-if":"error", "use-isnan":"error", "valid-typeof":"error", "no-import-assign":"error"}}]});
  const [res] = await eslint.lintText(code, {filePath:path.join(CLIENT, "bundle.js")});
  // кожна ціль окремо: імена з модулів іншої цілі (*.server.js / *.claude.js) дозволені лише з цього списку — кожне з них
  // викликається тільки під перевіркою SELF або S.preview (у збірці claude.ai їх немає зовсім, у збірці сервера немає makeLocalDb)
  const CROSS = {claude:["resyncAll", "refreshAccess", "stopPreview", "renderProposalBar", "watchProposals", "loadChangesets", "blobDownloader", "mcpSetupHTML", "webhooksPane", "previewMaps", "previewDiff", "api", "bootServer"], server:["makeLocalDb"]};
  let cross = 0;
  for(const t of ["claude", "server"]){
    const tm = B.modules(t), other = new Set(B.modules(t === "claude" ? "server" : "claude").flatMap(m => B.topNames(m.text)));
    const tc = `(function(){\n"use strict";\nconst TARGET = "${t}";\nconst ARTIFACT_URL = "";\n${tm.map(m => m.text.replace("__AGENT_DOCS__", '""')).join("\n")}\n})();\n`;
    const e2 = new ESLint({cwd:CLIENT, overrideConfigFile:true, overrideConfig:[{languageOptions:{ecmaVersion:2022, sourceType:"script", globals}, rules:{"no-undef":"error"}}]});
    const [r2] = await e2.lintText(tc, {filePath:path.join(CLIENT, "bundle-" + t + ".js")});
    for(const m of r2.messages){ const n = (m.message.match(/'([^']+)'/) || [])[1]; if(other.has(n) && !CROSS[t].includes(n)){ cross++; console.log(`✗ збірка ${t}: «${n}» є лише в модулях іншої цілі — оберніть виклик у перевірку SELF або перенесіть оголошення в спільний модуль`); } }
  }
  if(cross) process.exitCode = 1;
  const where = l => { let f = map[0]; for(const m of map) if(m[0] <= l) f = m; return `${f[1]}:${l - f[0]}`; };
  for(const m of res.messages) console.log(`✗ ${where(m.line)}  ${m.ruleId || ""}  ${m.message}`);
  console.log(res.messages.length ? `ESLint: зауважень ${res.messages.length}` : `✓ ESLint: без зауважень (${mods.length} модулів)`);
  if(res.messages.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(1); });

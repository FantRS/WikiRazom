// Перевірки збірки (node --test tests/build.test.js): build.js зупиняється на зламаному бандлі й називає винні файли
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
const ROOT = path.join(__dirname, ".."), CLIENT = fs.existsSync(path.join(ROOT, "build.js")) ? ROOT : path.join(ROOT, "client");
const LIB = [path.join(ROOT, "server", "lib"), path.join(ROOT, "lib")].find(d => fs.existsSync(path.join(d, "mermaid-core.js")));

test("англійський переклад зберігає назви інструментів, команди та гарячі клавіші", () => {
  const messages = JSON.parse(fs.readFileSync(path.join(CLIENT, "en.json"), "utf8"));
  const technical = /\b[a-z]+_[a-z_]+\b|[a-z]+=[a-z]+|[a-z]+\.ai\b|@[a-z-]+\/[a-z-]+|\b(?:Ctrl|Alt|Shift)\+[a-zA-Z0-9]+\b/g;
  for (const [source, translation] of Object.entries(messages)) {
    assert.ok(translation.trim(), source);
    for (const literal of source.match(technical) || []) {
      assert.ok(translation.includes(literal), `Зникло ${literal} у перекладі «${source}»`);
    }
  }
});

// копія клієнта в тимчасовій теці: src, build.js, agent-docs.md і спільний модуль (server/lib/mermaid-core.js)
const made = []; test.after(() => { for(const d of made) fs.rmSync(d, {recursive:true, force:true}); }); // тимчасові теки не лишаються в /tmp
function sandbox(){
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "studio-build-")); made.push(d);
  fs.cpSync(path.join(CLIENT, "src"), path.join(d, "src"), {recursive:true});
  for(const f of ["build.js", "localize.cjs", "en.json", "agent-docs.md"]) fs.copyFileSync(path.join(CLIENT, f), path.join(d, f));
  fs.mkdirSync(path.join(d, "server", "lib"), {recursive:true}); fs.copyFileSync(path.join(LIB, "mermaid-core.js"), path.join(d, "server", "lib", "mermaid-core.js"));
  return d;
}
const run = (d, ...a) => cp.spawnSync(process.execPath, [path.join(d, "build.js"), "--no-minify", ...a], {encoding:"utf8",env:{...process.env,NODE_PATH:path.dirname(path.dirname(require.resolve("wrz-ts-parser/package.json",{paths:[CLIENT]})))}});
const addModule = (d, name, text) => fs.writeFileSync(path.join(d, "src", "js", name), text);

test("чиста збірка проходить і пише обидві цілі", () => {
  const d = sandbox(); const r = run(d);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /claude \d+ байт/); assert.match(r.stdout, /server \d+ байт/);
  const html = fs.readFileSync(path.join(d, "dist", "artifact.html"), "utf8");
  assert.ok(html.includes("const ARTIFACT_URL = "), "ARTIFACT_URL вставлено");
  assert.ok(!html.includes("function makeServerDb") && !html.includes("function bootServer"), "серверний адаптер (*.server.js) не потрапляє в збірку claude.ai");
  assert.ok(fs.readFileSync(path.join(d, "dist", "index.html"), "utf8").includes("function makeServerDb"), "…але є в збірці сервера");
  assert.ok(!fs.readFileSync(path.join(d, "dist", "index.html"), "utf8").includes("function makeLocalDb"), "локальне сховище (*.claude.js) не потрапляє в збірку сервера");
});
test("--url задає ARTIFACT_URL", () => {
  const d = sandbox(); const r = run(d, "claude", "--url=https://claude.ai/artifact/test123");
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(d, "dist", "artifact.html"), "utf8").includes('"https://claude.ai/artifact/test123"'));
});
test("--url із </script> не закриває тег <script> і в нестисненій збірці", () => {
  const d = sandbox(); const r = run(d, "claude", "--url=https://claude.ai/artifact/x</script><script>alert(1)//");
  assert.strictEqual(r.status, 0, r.stderr);
  const html = fs.readFileSync(path.join(d, "dist", "artifact.html"), "utf8");
  assert.strictEqual(html.match(/<\/script/gi).length, 1, "рівно один </script> — кінець бандла");
  assert.ok(html.includes('"https://claude.ai/artifact/x\\u003c/script>'), "< екрановано як \\u003c");
});
test("дубль імені верхнього рівня: збірка падає й називає обидва файли", () => {
  const d = sandbox(); addModule(d, "98-test.js", "const svg=null;\n");
  const r = run(d);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /«svg».*07-editor-open-close\.js.*98-test\.js/);
});
test("дубль функції (тихе перевизначення) теж зупиняє збірку", () => {
  const d = sandbox(); addModule(d, "98-test.js", "function renderCrumbs(){}\n");
  const r = run(d); assert.strictEqual(r.status, 1); assert.match(r.stderr, /«renderCrumbs».*07-editor-open-close\.js.*98-test\.js/);
});
test("</script і <!-- у тексті модуля зупиняють збірку", () => {
  for(const t of ['const x = "</script>";\n', 'const y = "<!-- a -->";\n']){
    const d = sandbox(); addModule(d, "98-test.js", t);
    const r = run(d); assert.strictEqual(r.status, 1); assert.match(r.stderr, /98-test\.js: містить/);
  }
});
test("синтаксична помилка — код 1 (vm.Script)", () => {
  const d = sandbox(); addModule(d, "98-test.js", "function broken( {\n");
  const r = run(d); assert.strictEqual(r.status, 1); assert.match(r.stderr, /не розбирається/);
});
test("токен __AGENT_DOCS__ — рівно один і в 45-settings.js", () => {
  const d = sandbox(); addModule(d, "98-test.js", "const DOCS2 = __AGENT_DOCS__;\n");
  const r = run(d); assert.strictEqual(r.status, 1); assert.match(r.stderr, /__AGENT_DOCS__/);
});
test("невідоме поле S.<ім'я> зупиняє збірку", () => {
  const d = sandbox(); addModule(d, "98-test.js", "function t98(){ return S.notDeclaredAnywhere; }\n");
  const r = run(d); assert.strictEqual(r.status, 1); assert.match(r.stderr, /S\.notDeclaredAnywhere \(98-test\.js\)/);
});
test("прапорці «--…» не сприймаються як ціль збірки", () => {
  const d = sandbox(); const r = run(d, "--url", "https://claude.ai/artifact/x"); assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(d, "dist", "artifact.html")) && fs.existsSync(path.join(d, "dist", "index.html")));
});

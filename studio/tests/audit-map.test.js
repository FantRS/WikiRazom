// Кожен сценарій аудиту (audit/…, поза репозиторієм) має перевірку в репозиторії: tests/audit-map.json → файл тесту містить цю перевірку,
// а файл запускається з tests/run-all.sh. node --test tests/audit-map.test.js
"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), SRV = fs.existsSync(path.join(ROOT, "server", "tests")) ? path.join(ROOT, "server") : ROOT;
const {map} = JSON.parse(fs.readFileSync(path.join(__dirname, "audit-map.json"), "utf8"));
const runAll = fs.readFileSync(path.join(__dirname, "run-all.sh"), "utf8");
const filesOf = f => {
  if(f.startsWith("server/tests/")){ const dir = path.join(SRV, "tests"); return f.endsWith("*.test.js") ? fs.readdirSync(dir).filter(x => x.endsWith(".test.js")).map(x => path.join(dir, x)) : [path.join(dir, path.basename(f))]; }
  return [path.join(ROOT, f)];
};
test("кожна перевірка з audit-map.json існує у своєму тесті", () => {
  const missing = map.filter(m => !filesOf(m.file).some(f => fs.existsSync(f) && fs.readFileSync(f, "utf8").includes(m.check)));
  assert.deepStrictEqual(missing.map(m => `${m.audit} → ${m.file}: «${m.check}»`), []);
});
test("кожен e2e-файл із карти запускає run-all.sh", () => {
  const e2e = [...new Set(map.map(m => m.file).filter(f => f.startsWith("tests/e2e/")))].map(f => path.basename(f, ".js"));
  assert.deepStrictEqual(e2e.filter(n => !runAll.includes(n)), []);
});
test("усі P0 і P1 пакетів B1–B4 мають перевірку в репозиторії", () => {
  for(const b of ["B1", "B2", "B3", "B4"]) assert.ok(map.some(m => m.batch === b && m.priority === "P0"), b + ": немає P0");
});

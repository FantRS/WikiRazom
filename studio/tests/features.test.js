"use strict";
/* B9: перевірка схеми розуміє переходи між аркушами (link «sheet:…» / «node:…») як продовження процесу */
const test = require("node:test");
const assert = require("node:assert/strict");
const {Model, validate} = require("../lib/diagram");

// мінімальне сховище для Model: лише читання
function fakeStore(docs) {
  return {get: (col, id) => (docs[col] || {})[id], list: col => Object.entries(docs[col] || {}).map(([id, data]) => ({id, data})), revOf: () => 1};
}
const N = (type, text, x, y, extra) => ({type, text, x, y, w: 220, h: 84, ...(extra || {})});
const E = (from, to, label) => ({from, to, label: label || "", route: "elbow", style: "solid", arrow: "end"});

test("validate: блок із переходом на інший аркуш чи блок — не тупик і не ізольований", () => {
  const docs = {
    projects: {P: {name: "Т", sheetsM: {s2: {name: "Повернення", ord: 0}}}},
    "projects/P/nodes": {
      st: N("terminal", "Старт", 0, 0), a: N("process", "Прийняти", 0, 150, {link: "node:t"}), b: N("process", "Відправити", 0, 300, {link: "sheet:s2"}),
      c: N("process", "Тупик", 300, 300), lone: N("process", "Сам по собі", 600, 600, {link: "sheet:s2"}),
      t: N("process", "Повернути на склад", 0, 0, {sheet: "s2"}), t2: N("terminal", "Кінець", 0, 200, {sheet: "s2"})
    },
    "projects/P/edges": {e1: E("st", "a"), e2: E("a", "b"), e3: E("st", "c"), e4: E("t", "t2")}
  };
  const m = new Model(fakeStore(docs), "P"), iss = validate(m, "");
  const dead = iss.filter(i => i.code === "dead_end").flatMap(i => i.nodes);
  assert.ok(!dead.includes("b"), "перехід на аркуш — продовження процесу");
  assert.ok(dead.includes("c"), "звичайний тупик і далі знаходиться");
  assert.ok(!iss.some(i => i.code === "isolated" && i.nodes.includes("lone")), "блок лише з переходом не вважається ізольованим");
  // посилання на проєкт (підсхема) — як і раніше, не продовження
  docs["projects/P/nodes"].b = N("process", "Відправити", 0, 300, {link: "pOther"});
  assert.ok(validate(new Model(fakeStore(docs), "P"), "").some(i => i.code === "dead_end" && i.nodes.includes("b")), "підсхема не скасовує тупик");
  // порожнє «sheet:» — не перехід
  docs["projects/P/nodes"].b = N("process", "Відправити", 0, 300, {link: "sheet:"});
  assert.ok(validate(new Model(fakeStore(docs), "P"), "").some(i => i.code === "dead_end" && i.nodes.includes("b")));
});

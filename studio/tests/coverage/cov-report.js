// Звіт покриття коду клієнта e2e-тестами: node cov-report.js <тека з json> [--min=75] [--require=fn1,fn2] [--quiet]
// Дані збирає cov-preload.js (NODE_OPTIONS="-r …/cov-preload.js", COV_OUT=<тека>); збірка має бути без стискання (маркери модулів)
const fs = require("fs"), path = require("path");
const argv = process.argv.slice(2), arg = n => { const a = argv.find(x => x.startsWith("--" + n + "=")); return a ? a.slice(n.length + 3) : null; };
const dir = argv.find(a => !a.startsWith("--")) || path.join(__dirname, "cov");
const MIN = arg("min") != null ? +arg("min") : 0, REQUIRE = (arg("require") || "").split(",").filter(Boolean), QUIET = argv.includes("--quiet");
const files = fs.readdirSync(dir).filter(f => f.endsWith(".json"));
const modCov = {}; // module -> {len, covered:Uint8Array}
const fnCov = {};  // module -> Map(relStart -> {name, hit, len})
const suitesBy = {}; // module -> Set(suites)
for (const f of files) {
  const suite = f.split("-")[0];
  for (const e of JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))) {
    const src = e.source;
    const marks = [...src.matchAll(/\/\* ---- (\d\d[a-z]?-[^ ]+?\.js) ---- \*\//g)].map(m => ({name: m[1], start: m.index}));
    marks.forEach((m, i) => m.end = i + 1 < marks.length ? marks[i + 1].start : src.length);
    const cnt = new Int32Array(src.length).fill(-1);
    const ranges = [];
    for (const fn of e.functions) for (const r of fn.ranges) ranges.push(r);
    ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    for (const r of ranges) cnt.fill(r.count, r.startOffset, r.endOffset);
    const modOf = off => { for (const m of marks) if (off >= m.start && off < m.end) return m; return null; };
    for (const m of marks) {
      const len = m.end - m.start;
      if (!modCov[m.name]) modCov[m.name] = {len, covered: new Uint8Array(len), text: src.slice(m.start, m.end)};
      const mc = modCov[m.name];
      if (mc.len !== len) continue; // differs between targets (shouldn't)
      let any = false;
      for (let i = 0; i < len; i++) if (cnt[m.start + i] > 0) { mc.covered[i] = 1; any = true; }
      if (any) (suitesBy[m.name] = suitesBy[m.name] || new Set()).add(suite);
    }
    for (const fn of e.functions) {
      const r = fn.ranges[0]; const m = modOf(r.startOffset); if (!m || !fn.functionName) continue;
      const mm = fnCov[m.name] = fnCov[m.name] || new Map(); const k = r.startOffset - m.start;
      const cur = mm.get(k) || {name: fn.functionName, hit: 0, len: r.endOffset - r.startOffset};
      cur.hit += r.count; mm.set(k, cur);
    }
  }
}
const rows = [];
for (const [name, mc] of Object.entries(modCov)) {
  let tot = 0, cov = 0;
  for (let i = 0; i < mc.len; i++) { const ch = mc.text.charCodeAt(i); if (ch === 32 || ch === 10 || ch === 9) continue; tot++; if (mc.covered[i]) cov++; }
  const fns = fnCov[name] ? [...fnCov[name].values()] : [];
  const dead = fns.filter(f => !f.hit);
  rows.push({name, pct: (100 * cov / tot).toFixed(1), size: tot, fns: fns.length, uncalled: dead.length, uncalledBytes: dead.reduce((a, f) => a + f.len, 0), suites: [...(suitesBy[name] || [])].join(","), deadNames: dead.sort((a, b) => b.len - a.len).slice(0, 12).map(f => f.name + "(" + f.len + ")").join(" ")});
}
rows.sort((a, b) => a.pct - b.pct);
if (!QUIET) for (const r of rows) console.log(`${r.pct.padStart(5)}%  ${r.name.padEnd(28)} size=${String(r.size).padStart(6)} fns=${r.fns} uncalled=${r.uncalled} (${r.uncalledBytes}B)  [${r.suites}]\n        ${r.deadNames}`);
const T = rows.reduce((a, r) => (a.t += r.size, a.c += r.size * r.pct / 100, a), {t: 0, c: 0}), total = T.t ? 100 * T.c / T.t : 0;
console.log("TOTAL", total.toFixed(1) + "%", "(" + files.length + " знімків, " + rows.length + " модулів)");
let bad = 0;
if (total < MIN) { console.log(`✗ покриття ${total.toFixed(1)}% нижче за поріг ${MIN}%`); bad++; } else if (MIN) console.log(`✓ покриття ${total.toFixed(1)}% ≥ ${MIN}%`);
// кожна з названих функцій мала виконатися хоча б раз
const hit = new Map(); for (const mm of Object.values(fnCov)) for (const f of mm.values()) hit.set(f.name, (hit.get(f.name) || 0) + f.hit);
for (const n of REQUIRE) { if (hit.get(n) > 0) console.log("✓ виконано " + n); else { console.log("✗ не виконано " + n + (hit.has(n) ? "" : " (функцію не знайдено)")); bad++; } }
process.exitCode = bad ? 1 : 0;

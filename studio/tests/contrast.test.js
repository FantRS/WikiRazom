"use strict";
/* Контраст токенів теми (WCAG 1.4.3 / 1.4.11): текст — щонайменше 4.5:1, елементи інтерфейсу й межі полів — 3:1, у світлій і темній темах.
   Пари — ті, що справді використовуються в студії (styles.css, бейджі й підписи на полотні в 11-scene-rendering.js). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

// у робочій теці стилі лежать у ../src, в архіві — у ../client/src
const CSS = [path.join(__dirname, "..", "..", "src", "styles.css"), path.join(__dirname, "..", "client", "src", "styles.css"), path.join(__dirname, "..", "..", "client", "src", "styles.css")].find(p => fs.existsSync(p));

const tokens = block => { const o = {}; for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) o[m[1]] = m[2].trim(); return o; };
const parse = c => {
  c = String(c).trim();
  if (c[0] === "#") { let h = c.slice(1); if (h.length === 3) h = [...h].map(x => x + x).join(""); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]; }
  const p = c.match(/rgba?\(([^)]+)\)/)[1].split(",").map(Number); return [p[0], p[1], p[2], p[3] == null ? 1 : p[3]];
};
const blend = (fg, bg) => { const a = fg[3]; return [0, 1, 2].map(i => fg[i] * a + bg[i] * (1 - a)).concat(1); };
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// [назва, колір тексту/елемента, тло (або [напівпрозоре, під ним]), "text" | "ui", прозорість тексту]
const COLORS = ["blue", "teal", "green", "amber", "red", "violet", "grey", "default"];
const PAIRS = [
  ["приглушений текст на картці", "muted", "surface", "text"],
  ["приглушений текст на тлі", "muted", "bg", "text"],
  ["приглушений текст на surface-2", "muted", "surface-2", "text"],
  ["приглушений текст на полотні (легенда)", "muted", "canvas", "text"],
  ["акцентний текст", "accent", "surface", "text"],
  ["вибраний пункт меню / аркуш", "accent", ["accent-soft", "surface"], "text"],
  ["основна кнопка", "accent-ink", "accent", "text"],
  ["небезпечна дія", "danger", "surface", "text"],
  ["підказка / тост", "bg", "ink", "text"],
  ["банер-попередження", "k-amber-i", "k-amber-f", "text"],
  ["лічильники порівняння +N", "k-green-s", "surface", "text"],
  ["лічильники порівняння N змінено", "k-amber-s", "surface", "text"],
  ["лічильники порівняння −N", "k-red-s", "surface", "text"],
  ["знак питання в списку питань", "k-amber-s", "surface-2", "text"],
  ...["amber", "green", "blue", "red"].map(c => [`значок статусу на ${c}`, "surface", `k-${c}-s`, "text"]),
  ...["blue", "green", "red"].map(c => [`плашка задачі на ${c}`, "badge-ink", `k-${c}-s`, "text"]),
  ["лічильник коментарів", "badge-ink", "k-violet-s", "text"],
  ...COLORS.map(c => [`підпис ролі ${c}`, `k-${c}-i`, `k-${c}-f`, "text"]),
  ...COLORS.map(c => [`текст блока ${c}`, `k-${c}-i`, `k-${c}-f`, "text"]),
  ["межа поля вводу", "border-2", "surface", "ui"],
  ["рамка фокусу", "accent", "surface", "ui"],
  ["рамка фокусу на полотні", "accent", "canvas", "ui"],
  ["контур сірого блока", "k-grey-s", "canvas", "ui"],
  ["контур звичайного блока", "k-default-s", "canvas", "ui"],
  ["контур жовтого блока", "k-amber-s", "canvas", "ui"],
  ["лінія стрілки", "line", "canvas", "ui"],
  ["іконки --faint", "faint", "surface", "ui"],
  ["значок підсхеми (видаленої)", "accent-ink", "k-grey-s", "ui"],
  ["лічильник у вкладці (прозорість .8)", "ink-2", "surface", "text", 0.8],
  ["нижній рядок туру (прозорість .8)", "surface", "ink", "text", 0.8],
];

test("контраст токенів теми: текст ≥ 4.5:1, інтерфейс ≥ 3:1 (світла й темна теми)", { skip: !CSS && "немає styles.css поруч" }, () => {
  const css = fs.readFileSync(CSS, "utf8");
  const light = tokens(css.match(/:root\{([\s\S]*?)\n\}/)[1]);
  const dark = { ...light, ...tokens(css.match(/:root\[data-app-theme="dark"\]\{([\s\S]*?)\n\}/)[1]) };
  const bad = [];
  for (const [theme, T] of [["світла", light], ["темна", dark]]) {
    const col = v => { const raw = T[v]; assert.ok(raw, `токен --${v} (${theme})`); return parse(raw); };
    for (const [name, fg, bg, kind, op] of PAIRS) {
      const b = Array.isArray(bg) ? blend(col(bg[0]), col(bg[1])) : col(bg);
      let f = col(fg); if (op) f = [f[0], f[1], f[2], op]; if (f[3] < 1) f = blend(f, b);
      const r = ratio(f, b), need = kind === "text" ? 4.5 : 3;
      if (r < need) bad.push(`${theme}: ${name} — ${r.toFixed(2)} < ${need}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("плашки на полотні беруть колір тексту з токенів, а не жорсткий білий", { skip: !CSS && "немає вихідників" }, () => {
  const src = fs.readFileSync(path.join(path.dirname(CSS), "js", "11-scene-rendering.js"), "utf8");
  assert.ok(!/fill="#fff" text-anchor="middle"/.test(src), "текст плашок задачі й коментарів — var(--badge-ink)");
  assert.ok(/fill="var\(--k-\$\{safeCol\(rc\)\}-i\)"/.test(src), "підпис ролі на блоці — колір -i");
});

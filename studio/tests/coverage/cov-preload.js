// Підвантажується в e2e-тести (NODE_OPTIONS="-r tests/coverage/cov-preload.js"): вмикає покриття V8 на кожній сторінці Playwright
// і зберігає його в COV_OUT, коли сторінку, контекст чи браузер закривають
// дочірні процеси (npm root -g, сервер у тестах) не підвантажують цей файл: інакше кожен із них знову запускав би npm — нескінченний ланцюжок
process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || "").replace(/(^|\s)(-r|--require)[ =]?\S*cov-preload\.js/g, "").trim();
const fs = require("fs"), path = require("path");
const root = (process.env.NODE_PATH || "").split(path.delimiter).find(d => d && fs.existsSync(path.join(d, "playwright"))) || require("child_process").execSync("npm root -g").toString().trim();
const pw = require(root + "/playwright");
const OUT = process.env.COV_OUT || path.join(__dirname, "cov"); fs.mkdirSync(OUT, {recursive: true});
const SUITE = process.env.COV_SUITE || "suite";
let n = 0; const pages = new Set();
async function dump(p){
  if(!pages.has(p)) return; pages.delete(p);
  try{ const cov = await p.coverage.stopJSCoverage(); const keep = cov.filter(e => e.source && e.source.includes("/* ---- 01-utilities.js ---- */")).map(e => ({url:e.url, source:e.source, functions:e.functions}));
    if(keep.length) fs.writeFileSync(path.join(OUT, `${SUITE}-${process.pid}-${++n}.json`), JSON.stringify(keep)); }catch(e){ /* page already gone */ }
}
const origLaunch = pw.chromium.launch.bind(pw.chromium);
pw.chromium.launch = async (...a) => {
  const br = await origLaunch(...a);
  const origNewContext = br.newContext.bind(br);
  br.newContext = async (...b) => {
    const ctx = await origNewContext(...b);
    const origNewPage = ctx.newPage.bind(ctx);
    ctx.newPage = async (...c) => { const p = await origNewPage(...c); try{ await p.coverage.startJSCoverage({resetOnNavigation:false}); pages.add(p); const oc = p.close.bind(p); p.close = async (...d) => { await dump(p); return oc(...d); }; }catch(e){} return p; };
    const oclose = ctx.close.bind(ctx); ctx.close = async (...d) => { for(const p of ctx.pages()) await dump(p); return oclose(...d); };
    return ctx;
  };
  const obnp = br.newPage.bind(br); br.newPage = async (...c) => { const p = await obnp(...c); try{ await p.coverage.startJSCoverage({resetOnNavigation:false}); pages.add(p); const oc = p.close.bind(p); p.close = async (...d) => { await dump(p); return oc(...d); }; }catch(e){ /* покриття недоступне */ } return p; };
  const obclose = br.close.bind(br); br.close = async (...d) => { for(const c of br.contexts()) for(const p of c.pages()) await dump(p); return obclose(...d); };
  return br;
};

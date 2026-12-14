const fs=require('fs'),path=require('path'),os=require('os'),PATHS=require('./paths');
const pw=require(process.env.PW || require('child_process').execSync('npm root -g').toString().trim()+'/playwright');
const seed = {projects: {"rc-cherkasy": {name:"Навчальна схема",updatedAt:1}, second: {name:"Інша схема",updatedAt:2}}};
for (const op of require("../fixtures/seed-process")()) {
  const col = "projects/rc-cherkasy/" + (op.k === "n" ? "nodes" : "edges");
  (seed[col] ||= {})[op.id] = op.data;
}
const local = JSON.stringify(seed);
let failed=false;
(async()=>{const b=await pw.chromium.launch();
for(const vp of [{width:1440,height:900},{width:390,height:800}]){
const ctx=await b.newContext({viewport:vp,hasTouch:vp.width<500});const pg=await ctx.newPage();
await pg.route(/dagre/,r=>r.fulfill({body:fs.readFileSync(PATHS.dagre),contentType:'application/javascript'}));
const W=vp.width,H=vp.height;const errs=[];pg.on('pageerror',e=>errs.push(String(e).slice(0,200)));
await pg.addInitScript(s=>{if(!sessionStorage.x){localStorage.setItem('studio-schem-local-v2',s);localStorage.setItem('studio-tour-done','1');sessionStorage.x=1}},local);
await pg.goto('file://'+PATHS.artifact);await pg.waitForTimeout(500);
pg.setDefaultTimeout(5000); // крок, що «висить», — помилка за 5 с, а не за 30
// сповіщення (напр. «завантаження недоступне» у file://) лежить над меню й перехоплює клацання: прибираємо його перед кроком
const step=async(name,fn)=>{const n0=errs.length;try{await pg.evaluate(()=>window.__studio&&window.__studio.fn.hideToast());await fn();await pg.waitForTimeout(120);}catch(e){errs.push('STEP '+name+': '+String(e).split('\n')[0].slice(0,150));}if(errs.length===n0)console.log('✓',W,name);};
const PHONE=vp.width<=860; // на телефоні «Експорт» і «Версії» — у меню «⋯» (#eMore)
const topAct=async(id,label)=>{if(PHONE){await pg.click('#eMore');await pg.click(`#menu .mi:has-text("${label}")`);}else await pg.click(id);};
await step('open',()=>pg.click('[data-open="rc-cherkasy"]'));await pg.waitForTimeout(800);
await step('dbl empty',async()=>{await pg.mouse.dblclick(W*0.45,H*0.5);await pg.keyboard.type('Тест');await pg.keyboard.press('Tab');await pg.keyboard.type('Наступний');await pg.keyboard.press('Escape');});
for(const k of ['Control+z','Control+z','Control+Shift+z','Control+a','Control+c','Control+v','Control+d','Delete','Control+z','Shift+Digit1','Shift+Digit0','Shift+l','ArrowLeft','f','Escape','Escape','/','Escape','?','Escape','Control+f','Escape','1','Escape','9','Delete','c','Escape']){await step('key '+k,()=>pg.keyboard.press(k));}
await pg.waitForTimeout(600);
await step('ctx menu',async()=>{await pg.mouse.click(W*0.5,H*0.4,{button:'right'});await pg.keyboard.press('Escape');});
if(W>860) await step('theme',()=>pg.click('#eTheme'));
await step('export',async()=>{await topAct('#eExport','Експорт та імпорт');await pg.click('.menu .mi:has-text("PNG")');});
await step('versions',async()=>{await topAct('#eVersions','Версії');await pg.fill('#vName','v1');await pg.click('#vSave');await pg.keyboard.press('Escape');});
await step('filter',async()=>{await pg.click('#dFilter');await pg.click('.menu .mi >> nth=1');await pg.click('#dFilter');await pg.click('.menu .mi:has-text("Скинути")');});
await step('present',async()=>{await pg.click('#dPresent');await pg.keyboard.press('ArrowRight');await pg.keyboard.press('ArrowLeft');await pg.keyboard.press('Escape');});
await step('inspector toggle',async()=>{await pg.click('#eInsp');await pg.click('#eInsp');});
await step('home',()=>pg.click('#eHome'));
await step('new project',async()=>{await pg.click('#hNew');await pg.fill('#npName','Fuzz');await pg.click('[data-tpl=lanes]');await pg.click('#npGo');});
await pg.waitForTimeout(600);
await step('layout new',()=>pg.keyboard.press('Shift+l'));await pg.waitForTimeout(700);
await step('back home',()=>pg.click('#eHome'));
await step('trash',async()=>{const id=await pg.evaluate(()=>[...document.querySelectorAll('[data-open]')].map(e=>e.dataset.open).find(x=>x!=='rc-cherkasy'));await pg.click(`[data-more="${id}"]`);await pg.click('.menu .mi:has-text("Видалити")');await pg.click('#dlGo');await pg.click('[data-hv=trash]');await pg.click(`[data-more="${id}"]`);await pg.click('.menu .mi:has-text("Відновити")');});
await pg.screenshot({path:path.join(os.tmpdir(),`fz_${W}.png`)});
const ge=await pg.evaluate(()=>window.__studio.errors).catch(()=>[]);for(const g of ge)errs.push('GLOBAL '+g.kind+': '+g.message);
console.log(W,'errors',JSON.stringify(errs,null,1));if(errs.length){failed=true;for(const e of errs)console.log('✗',W,e);}await ctx.close();}
await b.close();if(failed){console.log('fuzz: є помилки');process.exitCode=1;}})().catch(e=>{console.error(e);process.exit(1);});

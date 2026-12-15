import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plan, publish } from "./git-guides.mjs";

test("зміна стороннього файла не робить інструкцію застарілою, видалення джерела робить",t=>{
  const dir=mkdtempSync(join(tmpdir(),"wiki-guide-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8"}).trim();
  git("init","-q");
  git("config","user.name","Test");
  git("config","user.email","test@example.invalid");
  writeFileSync(join(dir,"api.ts"),"export {}");
  git("add","api.ts");
  git("commit","-qm","base");
  const pack=join(dir,"guides");
  mkdirSync(pack);
  writeFileSync(join(pack,"test.json"),JSON.stringify({key:"test",title:"Тест",body:"Тестовий текст",diagram:"flowchart TD\n A --> B",links:[],sources:["api.ts"],reviewed:git("rev-parse","HEAD")}));
  git("add","guides");
  git("commit","-qm","unrelated");
  assert.deepEqual(plan(dir,pack).guides[0].stale,[]);
  git("rm","api.ts");
  git("commit","-qm","remove");
  assert.deepEqual(plan(dir,pack).guides[0].stale,["api.ts"]);
});

test("повторна публікація, ручні правки та нова схема",async()=>{
  const pages=[],diagrams=[],state={};
  const call=async(name,a)=>{
    const doc=pages.find(p=>p.id===a.pageId);
    switch(name){
      case "get_page_tree":return pages;
      case "list_studio_diagrams":return diagrams;
      case "create_page":pages.push({...a,id:String(pages.length+1),version:1});return pages.at(-1);
      case "read_page":return doc;
      case "update_page":
        assert.equal(doc.version,a.baseVersion);
        Object.assign(doc,a,{version:doc.version+1});
        return doc;
      case "create_studio_diagram":
        diagrams.push({...a,url:"/studio/#p-"+diagrams.length,nodeCount:2});return diagrams.at(-1);
      default:throw Error(name);
    }
  };
  const guide={key:"one",title:"Тест",body:"Кроки",diagram:"A --> B",links:[],sources:["a.ts"],reviewed:"a".repeat(40),stale:[]};
  const run=()=>publish({commit:"b".repeat(40),guides:[guide]},"wiki",call,state,()=>{});
  await run();
  assert.deepEqual((await run()).updated,[]);
  assert.equal(pages.length,2);
  assert.equal(diagrams.length,1);
  guide.diagram="A --> C";
  guide.stale=["a.ts"];
  assert.deepEqual((await run()).stale,["one"]);
  assert.equal(diagrams.length,2);
  assert.match(pages[1].contentMd,/Потрібна перевірка/);
  pages[1].version++;
  pages[1].contentMd="Людська правка";
  guide.body="Правка агента";
  assert.deepEqual((await run()).conflicts,["one"]);
  assert.equal(pages[1].contentMd,"Людська правка");
  assert.match(pages[0].contentMd,/ручні зміни/);
});
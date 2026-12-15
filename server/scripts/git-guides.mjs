import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { snapshot, changes } from "./git-snapshot.mjs";

const key = z.string().regex(/^[a-z][a-z0-9-]{0,48}$/);
const schema = z.object({
  key, title: z.string().min(1).max(100).regex(/^[^\r\n[\]]+$/),
  body: z.string().trim().min(10).max(50000),
  diagram: z.string().trim().min(10).max(10000),
  reviewed: z.string().regex(/^[a-f0-9]{40}$|^[a-f0-9]{64}$/),
  links: z.array(key), sources: z.array(z.string().min(1)).min(1)
}).strict();
const hash = s => createHash("sha256").update(s).digest("hex");

// Набір інструкцій з довіреної локальної теки, окремо від репозиторію для аналізу.
export function plan(repo, directory, ref = "HEAD") {
  const head = snapshot(repo, ref);
  const revisions = new Map([[head.commit, head]]);
  const guides = readdirSync(directory).filter(n => n.endsWith(".json")).sort().map(name => {
    const guide = schema.parse(JSON.parse(readFileSync(join(directory, name), "utf8")));
    if (name !== guide.key + ".json" || guide.key === "index") throw Error("Некоректний ключ " + name);
    if (!revisions.has(guide.reviewed)) revisions.set(guide.reviewed, snapshot(repo, guide.reviewed));
    const base = revisions.get(guide.reviewed);
    const matches = (path, source) => source.endsWith("/") ? path.startsWith(source) : path === source;
    for (const source of guide.sources) {
      if (!base.files.some(f => matches(f.path, source))) throw Error("Невідоме джерело " + source);
    }
    const delta = changes(base, head);
    const stale = Object.values(delta).flat().filter(p => guide.sources.some(s => matches(p, s)));
    return {...guide, stale};
  });
  if (!guides.length || guides.some(g => g.links.some(l => !guides.some(x => x.key === l)))) throw Error("Перевірте зв’язки інструкцій");
  return {commit:head.commit, guides};
}

export async function publish({commit, guides}, spaceId, call, state, save) {
  const tree = await call("get_page_tree", {spaceId,format:"json"});
  const diagrams = await call("list_studio_diagrams", {spaceId});
  const index = {key:"index", title:"WikiRazom · карта документації"};
  const pages = [index,...guides];
  const conflicts = [], updated = [];
  const msg = "Git · " + commit.slice(0,10);
  if (state.spaceId && state.spaceId !== spaceId) throw Error("Інший простір");
  state.spaceId = spaceId;
  state.pages ??= {};
  for (const {key,title} of pages) {
    if (Object.hasOwn(state.pages,key)) continue;
    if (tree.some(p => p.title === title)) throw Error("Назву вже зайнято: "+title);
    const p = await call("create_page",{spaceId,title,contentMd:"Готуємо інструкцію…",format:"json",message:msg,
      parentId:key === "index"?null:state.pages.index.id});
    state.pages[key]={id:p.id,version:p.version};
    save(state);
  }
  const link = g => "["+g.title+"](/p/"+state.pages[g.key].id+")";
  async function write(g,contentMd,checked) {
    const record = state.pages[g.key];
    const current = checked ?? await call("read_page",{pageId:record.id,format:"json"});
    if (current.spaceId !== spaceId || current.version !== record.version) {
      conflicts.push(g.key);
      return;
    }
    const digest = hash(g.title+"\n"+contentMd);
    if (record.digest === digest) return;
    const result = await call("update_page",{pageId:record.id,baseVersion:record.version,
      title:g.title,contentMd,message:msg,format:"json"});
    record.version=result.version;
    record.digest=digest;
    updated.push(g.key);
    save(state);
  }
  for (const g of guides) {
    const record = state.pages[g.key];
    const checked = await call("read_page",{pageId:record.id,format:"json"});
    if (checked.spaceId !== spaceId || checked.version !== record.version) {
      conflicts.push(g.key);
      continue;
    }
    const name = g.title+" · "+hash(g.diagram).slice(0,10);
    let diagram = diagrams.find(d => d.name === name);
    if (!diagram && record.diagram === name) { conflicts.push(g.key); continue; }
    if (!diagram) diagram = await call("create_studio_diagram",{spaceId,name,text:g.diagram});
    if (!diagram.nodeCount) throw Error("Порожня схема "+g.key);
    record.diagram=name;
    const status=g.stale.length ? "**Потрібна перевірка.** Змінилися джерела у Git ("+g.stale.length+")." : "";
    const related=[...g.links.map(k=>guides.find(other=>other.key===k)),index].map(link);
    await write(g,[status,g.body,"## Схема","[Відкрити в Studio]("+diagram.url+")","## Пов’язані статті",
      related.join(" · "),"Джерела на "+g.reviewed.slice(0,10)+"\n\n"+g.sources.map(s=>"- `"+s+"`").join("\n")].filter(Boolean).join("\n\n"),checked);
  }
  for (const key of Object.keys(state.pages)) {
    if (!pages.some(p=>p.key===key)) conflicts.push(key);
  }
  const rows=guides.map(g=>"- "+link(g)+" — "+(conflicts.includes(g.key)?"є ручні зміни, звірити":g.stale.length?"перевірити після змін ("+g.stale.length+")":"джерела без змін"));
  await write(index,["Оберіть інструкцію. Відкрийте граф унизу статті, щоб перейти до суміжних тем.",
    rows.join("\n"),"## Як читати статус","Перевіряємо лише пов’язані файли з комітів Git. Зміна коду потребує звірки кроків. Незбережені у Git зміни сюди не потрапляють.",
    "Останній коміт · "+commit.slice(0,10)].join("\n\n"));
  return {commit,updated,conflicts,stale:guides.filter(g=>g.stale.length).map(g=>g.key),index:state.pages.index.id};
}
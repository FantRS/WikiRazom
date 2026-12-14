import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import type { SearchRow } from "./search/run.js";

type Result = { id:string; score:number; payload:{version:number} };
const enabled=process.env.WIKI_SEMANTIC==="1" && !!process.env.WIKI_VECTOR_KEY;
const collection="wiki_mini_v1_"+(process.env.PORT==="3426"?"local":process.env.WIKI_LOAD_PG_BIN?"bench":"qa");
const root="http://127.0.0.1:16433/collections/"+collection;

async function request(path:string,method:string,body?:unknown) {
    const response=await fetch(root+path,{method,headers:{"Content-Type":"application/json","api-key":process.env.WIKI_VECTOR_KEY!},
        redirect:"error",signal:AbortSignal.timeout(2500),body:body?JSON.stringify(body):undefined});
    if(!response.ok) throw Error("Qdrant "+response.status);
    return (await response.json()).result;
}

function encoder(){
    const child=spawn("python",["-u",fileURLToPath(new URL("../scripts/encode.py",import.meta.url))],{
        windowsHide:true,stdio:["pipe","pipe","ignore"],env:{
            PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,USERPROFILE:process.env.USERPROFILE,
            APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA,TEMP:process.env.TEMP,
            HF_HUB_OFFLINE:"1",PYTHONUTF8:"1",TOKENIZERS_PARALLELISM:"false",
        }});
    let next=0, dead=false;
    const pending=new Map<number,(vectors?:number[][])=>void>();
    const stop=()=>{dead=true;for(const finish of pending.values()) finish();};
    child.once("error",stop);
    child.stdin.on("error",stop);
    child.once("exit",stop);
    createInterface({input:child.stdout}).on("line",line=>{
        try {const {id,vectors}=JSON.parse(line);pending.get(id)?.(vectors);} catch { /* Невалідна відповідь завершиться за тайм-аутом. */ }
    });
    return {
        close(){child.stdin.end();stop();},
        encode(texts:string[],timeout:number){
            return new Promise<number[][]>((resolve,reject)=>{
                if(dead || pending.size>=12) return reject(Error("Модель недоступна"));
                const id=++next;
                const timer=setTimeout(()=>pending.get(id)?.(),timeout);
                pending.set(id,vectors=>{
                    clearTimeout(timer);pending.delete(id);
                    if(vectors?.length===texts.length) resolve(vectors);else reject(Error("Модель не відповіла"));
                });
                child.stdin.write(JSON.stringify({id,texts})+"\n");
            });
        },
    };
}

const engines=new WeakMap<Db,ReturnType<typeof encoder>>();
export function startSemantic(db:Db) {
    if(!enabled) return ()=>{};
    const model=encoder();
    let closed=false, timer:NodeJS.Timeout|undefined, initialized=false;
    const versions=new Map<string,number>();
    let changed:{id:string;version:number}[]=[];
    let refresh=0;
    const update=async()=>{
        let delay=5000;
        try {
            if(!initialized) {
                try {await request("","GET");} catch {await request("","PUT",{vectors:{size:384,distance:"Cosine"}});}
                await model.encode(["Пошук"],60000);
                let offset:string|undefined;
                do {
                    const part=await request("/points/scroll","POST",{offset,limit:512,with_payload:true,with_vector:false});
                    for(const point of part.points) versions.set(point.id,point.payload?.version ?? -1);
                    offset=part.next_page_offset;
                } while(offset && !closed);
                if(closed) return;
                initialized=true; engines.set(db,model);
            }
            if(Date.now()>=refresh) {
                const rows=await db.query<{id:string;version:number}>("SELECT id,version FROM pages WHERE status='published' AND deleted_at IS NULL");
                const ids=new Set(rows.map(r=>r.id));
                const gone=[...versions.keys()].filter(id=>!ids.has(id));
                if(gone.length) {
                    await request("/points/delete?wait=true","POST",{points:gone});
                    gone.forEach(id=>versions.delete(id));
                }
                changed=rows.filter(r=>versions.get(r.id)!==r.version);
                refresh=Date.now()+5000;
            }
            if(changed.length>3) delay=90;
            if(changed.length) {
                const pages=await db.query("SELECT id,version,title,left(content_md,1400) AS body FROM pages WHERE id=ANY($1::text[]) AND deleted_at IS NULL AND status='published'",[changed.splice(0,3).map(r=>r.id)]);
                if(pages.length){
                    const vectors=await model.encode(pages.map(p=>p.title+" "+p.title+" "+p.body),30000);
                    await request("/points?wait=true","PUT",{points:pages.map((p,i)=>({id:p.id,vector:vectors[i],payload:{version:p.version}}))});
                    pages.forEach(p=>versions.set(p.id,p.version));
                }
            }
        } catch {if(closed) return; delay=15000;console.warn("[search] Семантичний індекс недоступний. Працює текстовий пошук.");}
        if(!closed){timer=setTimeout(update,delay);timer.unref();}
    };
    void update();
    return ()=>{closed=true;clearTimeout(timer);engines.delete(db);model.close();};
}

export async function semanticHits(db:Db,q:string,spaceId:string|undefined,readable:(space:string)=>Promise<string[]|undefined>):Promise<SearchRow[]> {
    const model=engines.get(db);
    if(!model || q.trim().length<4 || q.length>180 || /["*:|]|(^|\s)-/.test(q)) return [];
    const [vector]=await model.encode([q],145);
    const matches:Result[]=(await request("/points/query","POST",{query:vector,limit:30,score_threshold:0.46,with_payload:true})).points;
    if(!matches.length) return [];
    const rows=await db.query(`SELECT p.id,p.version,p.space_id,p.title,p.icon,p.updated_at,s.key,left(p.content_md,220) AS snippet
        FROM pages p JOIN spaces s ON p.space_id=s.id WHERE p.id=ANY($1::text[]) AND p.status='published'
        AND p.deleted_at IS NULL AND s.archived_at IS NULL AND ($2::text IS NULL OR p.space_id=$2)`,[matches.map(m=>m.id),spaceId || null]);
    const hits:SearchRow[]=[];
    for(const m of matches){
        const row=rows.find(r=>r.id===m.id && r.version===m.payload.version);
        if(!row || !(await readable(row.space_id))?.includes(row.id)) continue;
        hits.push({pageId:row.id,spaceId:row.space_id,spaceKey:row.key,title:row.title,icon:row.icon,
            snippet:row.snippet,score:m.score,highlights:[],matchedIn:"body",updatedAt:new Date(row.updated_at).toISOString()});
    }
    return hits;
}

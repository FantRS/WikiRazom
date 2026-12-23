import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import type { SearchRow } from "./search/run.js";

import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { getSetting } from "./settings.js";

type Payload = { pageId: string; version: number; start: number; total: number };
type Result = { score: number; payload: Payload };
type Page = { id: string; version: number; title: string; body: string };
type Request = (path: string, method: string, body?: unknown) => Promise<any>;
type Model = Pick<ReturnType<typeof encoder>, "encode">;

// Відновлений дамп містить той самий UUID. Розрізняємо цілі за адресою БД або шляхом PGlite.
// Логін, пароль та параметри з'єднання до назви індексу не потрапляють.
export function vectorNamespace(env: NodeJS.ProcessEnv) {
    if (env.WIKI_VECTOR_NAMESPACE !== undefined) return env.WIKI_VECTOR_NAMESPACE;
    const url = env.DATABASE_URL ? new URL(env.DATABASE_URL) : undefined;
    const location = url ? [url.hostname, url.port || "5432", url.pathname] : [resolve(env.PGLITE_DIR || "./data/pglite")];
    return createHash("sha256").update(JSON.stringify(location)).digest("hex").slice(0, 24);
}

export async function collectionName(db: Db, namespace = vectorNamespace(process.env)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(namespace)) throw Error("Некоректний WIKI_VECTOR_NAMESPACE");
    const key = "semantic.instanceId";
    let id = await getSetting<string>(db, key);
    if (!id) {
        await db.query("INSERT INTO settings(key,value) VALUES ($1,$2::jsonb) ON CONFLICT DO NOTHING",
            [key, JSON.stringify(randomUUID())]);
        id = await getSetting<string>(db, key);
    }
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) throw Error("Некоректний ідентифікатор пошукового індексу");
    // Залишаємо місце для вкладених шляхів сегментів Qdrant у Windows.
    return "wm2_" + createHash("sha256").update(JSON.stringify([namespace, id])).digest().subarray(0, 16).toString("base64url");
}

function qdrant(collection: string): Request {
    const root = "http://127.0.0.1:16433/collections/" + collection;
    return async (path, method, body) => {
        const response = await fetch(root + path, { method, headers: { "Content-Type": "application/json", "api-key": process.env.WIKI_VECTOR_KEY! },
            redirect: "error", signal: AbortSignal.timeout(2500), body: body ? JSON.stringify(body) : undefined });
        if (!response.ok) throw Error("Qdrant " + response.status);
        return (await response.json()).result;
    };
}

export function encoderIdentity(env: NodeJS.ProcessEnv) {
    // PyTorch використовує getpass.getuser() для вибору каталогу кешу.
    return { USERNAME: env.USERNAME || env.USER || "wikirazom" };
}

function encoder(){
    const child=spawn("python",["-u",fileURLToPath(new URL("../scripts/encode.py",import.meta.url))],{
        windowsHide:true,stdio:["pipe","pipe","ignore"],env:{
            ...encoderIdentity(process.env),PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,USERPROFILE:process.env.USERPROFILE,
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

// Короткі вікна з перекриттям зменшують обрізання моделлю. Координати в символах PostgreSQL.
export function fragments(page: Page) {
    const parts: { text: string; start: number }[] = [];
    for (const [value, isTitle] of [[page.title, true], [page.body, false]] as const) {
        const chars = Array.from(value);
        for (let start = 0; start < chars.length; start += 92) {
            const text = chars.slice(start, start + 112).join("");
            if (text.trim()) parts.push({ text, start: isTitle ? 0 : start });
            if (start + 112 >= chars.length) break;
        }
    }
    return parts;
}

export async function indexPage(page: Page, model: Model, request: Request, stopped: () => boolean) {
    const parts = fragments(page);
    // Після обриву частковий запис буде повторено, включно з видаленням незавершених фрагментів.
    await request("/points/delete?wait=true", "POST", { filter: { must: [{ key: "pageId", match: { value: page.id } }] } });
    for (let i = 0; i < parts.length; i += 16) {
        if (stopped()) return false;
        const batch = parts.slice(i, i + 16);
        const vectors = await model.encode(batch.map(p => p.text), 30000);
        if (stopped()) return false;
        const points = batch.map(({ start }, j) => ({
            id: randomUUID(), vector: vectors[j],
            payload: { pageId: page.id, version: page.version, total: parts.length, start },
        }));
        await request("/points?wait=true", "PUT", { points });
    }
    return true;
}

export async function readVersions(request: Request, stopped: () => boolean) {
    const seen = new Map<string, { count: number; version: number; total: number }>();
    let offset: string | undefined;
    do {
        const part = await request("/points/scroll", "POST", { offset, limit: 512, with_payload: true, with_vector: false });
        for (const { payload: p } of part.points as {payload: Payload}[]) {
            const row = seen.get(p.pageId) ?? { count: 0, version: p.version, total: p.total };
            if (row.version !== p.version || row.total !== p.total) row.version = -1;
            row.count++;
            seen.set(p.pageId, row);
        }
        offset = part.next_page_offset;
    } while (offset && !stopped());
    const versions = new Map<string, number>();
    for (const [id, row] of seen) versions.set(id, row.count === row.total ? row.version : -1);
    return versions;
}

const engines = new WeakMap<Db, { model: Model; request: Request; versions: Map<string, number> }>();
export function startSemantic(db: Db) {
    if (process.env.WIKI_SEMANTIC !== "1" || !process.env.WIKI_VECTOR_KEY) return () => {};
    const model = encoder();
    let closed = false, timer: NodeJS.Timeout | undefined;
    let request: Request | undefined;
    let versions = new Map<string, number>();
    const retryAt = new Map<string, number>();
    let changed: {id: string; version: number}[] = [];
    let refresh = 0;
    const update = async () => {
        let delay = 5000;
        try {
            if (!request) {
                const client = qdrant(await collectionName(db));
                try { await client("", "GET"); } catch { await client("", "PUT", {vectors:{size:384,distance:"Cosine"}}); }
                await client("/index?wait=true", "PUT", { field_name: "pageId", field_schema: "keyword" });
                await model.encode(["Пошук"], 60000);
                versions = await readVersions(client, () => closed);
                if (closed) return;
                request = client;
                engines.set(db, { model, request, versions });
            }
            if (Date.now() >= refresh) {
                const rows = await db.query<{id:string;version:number}>("SELECT id,version FROM pages WHERE status='published' AND deleted_at IS NULL");
                const ids = new Set(rows.map(r => r.id));
                const gone = [...versions.keys()].filter(id => !ids.has(id));
                for (let i = 0; i < gone.length; i += 256) {
                    const batch = gone.slice(i, i + 256);
                    await request("/points/delete?wait=true", "POST", { filter: { must: [{ key: "pageId", match: { any: batch } }] } });
                    batch.forEach(id => { versions.delete(id); retryAt.delete(id); });
                }
                const now = Date.now();
                changed = rows.filter(r => versions.get(r.id) !== r.version && (retryAt.get(r.id) ?? 0) <= now);
                refresh = Date.now() + 5000;
            }
            if (changed.length > 3) delay = 90;
            if (changed.length) {
                const pages = await db.query<Page>("SELECT id,version,title,content_md AS body FROM pages WHERE id=ANY($1::text[]) AND deleted_at IS NULL AND status='published'", [changed.splice(0,3).map(r => r.id)]);
                for (const page of pages) {
                    if (closed) return;
                    versions.set(page.id, -1);
                    try {
                        if (await indexPage(page, model, request, () => closed)) {
                            versions.set(page.id, page.version);
                            retryAt.delete(page.id);
                        }
                    } catch {
                        if (closed) return;
                        retryAt.set(page.id, Date.now() + 30_000);
                        console.warn("[search] Не вдалося проіндексувати сторінку. Повторимо пізніше.");
                    }
                }
            }
        } catch {
            if (closed) return;
            delay = 15000;
            console.warn("[search] Семантичний індекс недоступний. Працює текстовий пошук.");
        }
        if (!closed) { timer = setTimeout(update, delay); timer.unref(); }
    };
    void update();
    return () => { closed = true; clearTimeout(timer); engines.delete(db); model.close(); };
}

type Readable = (space: string) => Promise<string[] | undefined>;
export async function semanticHits(db: Db, q: string, spaceId: string | undefined, readable: Readable): Promise<SearchRow[]> {
    const engine = engines.get(db);
    if (!engine || q.trim().length < 4 || q.length > 180 || /["*:|]|(^|\s)-/.test(q)) return [];
    const [vector] = await engine.model.encode([q], 145);
    const result = await engine.request("/points/query/groups", "POST", {
        query: vector, group_by: "pageId", group_size: 1, limit: 30, score_threshold: 0.46, with_payload: true,
    });
    const matches: Result[] = result.groups.flatMap((g: {hits: Result[]}) => g.hits);
    return matchPages(db, matches.filter(m => engine.versions.get(m.payload.pageId) === m.payload.version), spaceId, readable);
}

export async function matchPages(db: Db, matches: Result[], spaceId: string | undefined, readable: Readable): Promise<SearchRow[]> {
    if (!matches.length) return [];
    const rows = await db.query(`SELECT p.id,p.version,p.space_id,p.title,p.icon,p.updated_at,s.key,
        substring(p.content_md FROM m.pos + 1 FOR 220) AS snippet
        FROM unnest($1::text[], $3::int[]) AS m(id,pos) JOIN pages p ON p.id=m.id JOIN spaces s ON p.space_id=s.id
        WHERE p.status='published' AND p.deleted_at IS NULL AND s.archived_at IS NULL AND ($2::text IS NULL OR p.space_id=$2)`,
        [matches.map(m => m.payload.pageId), spaceId || null, matches.map(m => m.payload.start)]);
    const hits: SearchRow[] = [];
    for (const m of matches) {
        const row = rows.find(r => r.id === m.payload.pageId && r.version === m.payload.version);
        if (!row || !(await readable(row.space_id))?.includes(row.id)) continue;
        hits.push({pageId:row.id,spaceId:row.space_id,spaceKey:row.key,title:row.title,icon:row.icon,
            snippet:row.snippet,score:m.score,highlights:[],matchedIn:"body",updatedAt:new Date(row.updated_at).toISOString()});
    }
    return hits;
}

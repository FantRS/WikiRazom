import type { Db } from "./db.js";
import { AppError } from "./types.js";

function limit(name:string) {
    const n=Number(process.env[name] ?? 0);
    if (!Number.isSafeInteger(n) || n<0) throw Error(name);
    return n;
}
export async function storageUsage(db:Db) {
    const rows=await db.query<{id:string;name:string;bytes:string;files:string}>(`
        SELECT s.id,s.name,coalesce(sum(a.size_bytes),0)::text bytes,count(a.id)::text files
        FROM spaces s LEFT JOIN pages p ON p.space_id=s.id
        LEFT JOIN attachments a ON a.page_id=p.id AND a.deleted_at IS NULL
        GROUP BY s.id,s.name ORDER BY s.name`);
    const totals=await db.one("SELECT coalesce(sum(octet_length(data)),0) bytes,count(*) blobs FROM attachment_blobs");
    return { spaces:rows.map(r=>({...r,bytes:Number(r.bytes),files:Number(r.files)})),
        bytes:Number(totals!.bytes),blobs:Number(totals!.blobs),quota:limit("WIKI_STORAGE_BYTES"),spaceQuota:limit("WIKI_SPACE_BYTES") };
}
export async function storeBlob(t:Db,pageId:string,hash:string,data:Buffer) {
    // Серіалізація завантажень і очищення, включно з паралельними процесами.
    await t.query("LOCK TABLE attachment_blobs IN SHARE ROW EXCLUSIVE MODE");
    const cap=limit("WIKI_SPACE_BYTES");
    if(cap){
        const used=await t.one(`SELECT coalesce(sum(a.size_bytes),0) bytes FROM attachments a JOIN pages p ON p.id=a.page_id
            WHERE a.deleted_at IS NULL AND p.space_id=(SELECT space_id FROM pages WHERE id=$1)`,[pageId]);
        if(Number(used!.bytes)+data.length>cap) throw new AppError(413,"quota","Перевищено квоту простору");
    }
    const inserted=await t.one("INSERT INTO attachment_blobs VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING sha256",[hash,data]);
    const total=limit("WIKI_STORAGE_BYTES");
    if(inserted && total && Number((await t.one("SELECT sum(octet_length(data)) bytes FROM attachment_blobs"))!.bytes)>total)
        throw new AppError(413,"quota","Перевищено квоту сховища");
}
export async function collectBlobs(t:Db,hash?:string){
    await t.query("LOCK TABLE attachment_blobs IN SHARE ROW EXCLUSIVE MODE");
    await t.query(`DELETE FROM attachment_blobs b WHERE ${hash?"b.sha256=$1 AND ":""}
        NOT EXISTS (SELECT 1 FROM attachments a WHERE a.sha256=b.sha256 AND a.deleted_at IS NULL)`,hash?[hash]:[]);
}

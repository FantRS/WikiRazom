// Тест перенесення старих вкладень на одноразовій PostgreSQL.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { startEmbeddedPostgres } from "./loadtest/seed.ts";
import { openDb } from "../src/db.ts";
import { backup } from "./backup-lib.ts";
import { verifyRestore } from "./verify-restore.ts";

const temp=mkdtempSync(join(tmpdir(),"wrz-migrate-"));
if(process.env.PG_BIN)process.env.WIKI_LOAD_PG_BIN=process.env.PG_BIN;
const cluster=await startEmbeddedPostgres(join(temp,"pg"),temp,true);
const url="postgresql://wrz@127.0.0.1:"+cluster.port+"/postgres";
process.env.PGPASSWORD="wrz";
let db;
try{
    db=await openDb({url});
    await db.query("INSERT INTO spaces(id,key,name) VALUES('s','s','S')");
    await db.query("INSERT INTO pages(id,space_id,title) VALUES('p','s','P')");
    const bytes=Buffer.from("Дані із резервної копії");
    await db.query(`INSERT INTO attachments(id,page_id,file_name,mime_type,size_bytes,sha256,data,uploaded_by_type)
        SELECT n::text,'p','file.txt','text/plain',octet_length($1::bytea),encode(sha256($1::bytea),'hex'),$1,'user'
        FROM generate_series(1,2) n`,[bytes]);
    for(let i=0;i<2;i++){
        await db.close();
        db=await openDb({url});
        assert.equal((await db.one("SELECT count(*)::int n FROM attachment_blobs")).n,1);
        assert.equal((await db.one("SELECT count(*)::int n FROM attachments a JOIN attachment_blobs b USING(sha256) WHERE b.data=$1 AND octet_length(a.data)=0",[bytes])).n,2);
    }
    const out=join(temp,"test.dump");
    await backup({target:{kind:"postgres",url},out,studioDir:null});
    await verifyRestore(out);
}finally{
    await db?.close();
    cluster.stop();
    rmSync(temp,{recursive:true,force:true,maxRetries:4});
}

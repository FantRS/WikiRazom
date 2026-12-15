// Ізольований стенд для check-mfa.py. Усі дані живуть тільки в пам’яті.
import {openDb} from "../src/db.ts";
import {buildApp} from "../src/http.ts";
import {readFileSync} from "node:fs";
import {createServer} from "node:https";
const db=await openDb({pgliteDir:"memory"});
const app=await buildApp({db,logger:false});
await app.ready();
await db.query("INSERT INTO users(id,email,name,password_hash,is_admin) VALUES ('test','tester@example.invalid','Tester','!',true)");
await db.query("INSERT INTO wiki_identities(issuer,subject,user_id) VALUES ($1,$2,'test')",[process.env.WIKI_OIDC_ISSUER,process.env.TEST_SUB]);
const server=createServer({cert:readFileSync(process.env.NODE_EXTRA_CA_CERTS),key:readFileSync(process.env.TEST_KEY)},async(req,res)=>{
    const data=[];
    for await(const chunk of req)data.push(chunk);
    const result=await app.inject({method:req.method,url:req.url,headers:req.headers,payload:data.length?Buffer.concat(data):undefined});
    res.writeHead(result.statusCode,result.headers);
    res.end(result.rawPayload);
});
server.listen(Number(new URL(process.env.PUBLIC_URL).port),"127.0.0.1",()=>console.log("READY"));

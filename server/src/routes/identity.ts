import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import { createSession, userFromSession } from "../auth.js";
import { type Db } from "../db.js";
import { forbidden } from "../types.js";
import { SESSION_COOKIE } from "./shared.js";

const localIssuer = "http://127.0.0.1:18419/realms/wikirazom";
const cookie = "wrz_identity";
const options = { httpOnly:true, sameSite:"lax" as const, path:"/api/identity" };
type Attempt = { until:number; state:string; nonce:string; verifier:string; link?:string };

export function registerIdentity(app: FastifyInstance, db: Db, sessionOptions: (req: FastifyRequest)=> {
    httpOnly:boolean; sameSite:"lax"; path:string; secure:boolean; maxAge:number;
}) {
    const base=process.env.PUBLIC_URL ?? "";
    const required=process.env.WIKI_REQUIRE_MFA==="1";
    const remote=process.env.WIKI_OIDC_ISSUER;
    const issuer=remote || localIssuer;
    if(required && !remote) throw Error("WIKI_OIDC_ISSUER must be configured for MFA");
    if(remote && (new URL(remote).protocol!=="https:" || new URL(base).protocol!=="https:" || new URL(base).origin!==base || !process.env.WIKI_OIDC_CLIENT))
        throw Error("HTTPS PUBLIC_URL, HTTPS WIKI_OIDC_ISSUER and WIKI_OIDC_CLIENT required");
    const enabled=!!remote || process.env.WIKI_IDENTITY==="1" && /^http:\/\/127\.0\.0\.1:342[67]$/.test(base) && process.env.HOST==="127.0.0.1";
    const attempts=new Map<string,Attempt>();
    const callback=base+"/api/identity/callback";
    let provider: oidc.Configuration | undefined;
    async function config(){
        if(!provider) {
            const client=await oidc.discovery(new URL(issuer),remote?process.env.WIKI_OIDC_CLIENT!:"wiki-desktop",undefined,oidc.None(),remote?{execute:[oidc.enableNonRepudiationChecks]}:{execute:[oidc.allowInsecureRequests]});
            client.timeout=5;
            provider=client;
        }
        return provider;
    }
    app.get("/api/identity/status",{config:{public:true}},async req=>{
        if(!enabled) return {enabled:false};
        const linked=req.actor?.type==="user" && !!await db.one("SELECT 1 FROM wiki_identities WHERE user_id=$1 AND issuer=$2",[req.actor.id,issuer]);
        return {enabled,linked,required};
    });
    if(!enabled) return;
    app.addHook("onReady", async()=>{
        await db.query("CREATE TABLE IF NOT EXISTS wiki_identities(issuer text NOT NULL,subject text NOT NULL,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,PRIMARY KEY(issuer,subject),UNIQUE(issuer,user_id))");
    });
    app.post("/api/identity/start",{config:{public:true}},async(req,reply)=>{
        if(req.headers.origin!==base || req.headers.host!==new URL(base).host) throw forbidden();
        const link=(req.body as {link?:boolean})?.link===true;
        const user=await userFromSession(db,req.cookies[SESSION_COOKIE]);
        if(link && (required || !user)) throw forbidden();
        for(const [k,v] of attempts) if(v.until<Date.now()) attempts.delete(k);
        if(attempts.size>=256) return reply.code(429).send({error:"Повторіть пізніше"});
        try {
            const client=await config();
            const key=randomBytes(32).toString("hex");
            const entry={until:Date.now()+300000,state:oidc.randomState(),nonce:oidc.randomNonce(),verifier:oidc.randomPKCECodeVerifier(),link:link?user!.id:undefined};
            const url=oidc.buildAuthorizationUrl(client,{redirect_uri:callback,scope:"openid",prompt:"login",
                ...(required?{acr_values:"2",claims:JSON.stringify({id_token:{acr:{essential:true,values:["2"]}}})}:{}),
                state:entry.state,nonce:entry.nonce,code_challenge_method:"S256",code_challenge:await oidc.calculatePKCECodeChallenge(entry.verifier)});
            attempts.set(key,entry);
            reply.setCookie(cookie,key,{...options,secure:!!remote,maxAge:300});
            return {url:url.href};
        } catch { return reply.code(503).send({error:"Keycloak недоступний."}); }
    });
    app.get("/api/identity/callback",{config:{public:true}},async(req,reply)=>{
        const key=req.cookies[cookie] || "";
        const entry=attempts.get(key);
        attempts.delete(key);
        reply.clearCookie(cookie,options);
        reply.header("Cache-Control","no-store").header("Referrer-Policy","no-referrer");
        if(!entry || entry.until<Date.now()) return reply.redirect("/login?identity=expired");
        try {
            const tokens=await oidc.authorizationCodeGrant(await config(),new URL(req.url,base),{
                pkceCodeVerifier:entry.verifier, expectedState:entry.state, expectedNonce:entry.nonce,idTokenExpected:true});
            const sub=tokens.claims()?.sub;
            if(!sub || (required && tokens.claims()?.acr!=="2")) throw Error();
            if(entry.link) {
                const user=await userFromSession(db,req.cookies[SESSION_COOKIE]);
                if(!user || user.id!==entry.link) throw Error();
                await db.query("INSERT INTO wiki_identities(issuer,subject,user_id) VALUES($1,$2,$3)",[issuer,sub,user.id]);
                return reply.redirect("/?identity=linked");
            }
            const account=await db.one("SELECT u.id FROM wiki_identities i JOIN users u ON i.user_id=u.id WHERE issuer=$1 AND subject=$2 AND NOT u.disabled",[issuer,sub]);
            if(!account) return reply.redirect("/login?identity=unlinked");
            reply.setCookie(SESSION_COOKIE,await createSession(db,account.id,required),{...sessionOptions(req),...(remote?{secure:true}:{})});
            return reply.redirect("/");
        } catch { return reply.redirect("/login?identity=failed"); }
    });
}

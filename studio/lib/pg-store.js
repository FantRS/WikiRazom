"use strict";
const {Worker,MessageChannel,receiveMessageOnPort} = require("node:worker_threads");
const {existsSync} = require("node:fs");
const {join} = require("node:path");
const {JsonStore,projectOf} = require("./store");

// Під час переходу старе сховище читається лише для першої ініціалізації. Воно лишається придатним для відкату.
function legacySnapshot(dir) {
  const file = join(dir,"studio.db");
  if (!existsSync(file)) return null;
  const {DatabaseSync} = require("node:sqlite");
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    const docs = db.prepare("SELECT col,id,data FROM docs").all().map(r=>({col:r.col,id:r.id,body:JSON.parse(r.data)}));
    const revs = db.prepare("SELECT pid,seq FROM revs").all().map(r=>[r.pid,r.seq]);
    const seq = Number(db.prepare("SELECT v FROM meta WHERE k='seq'").get()?.v || 0);
    return {docs,revs,seq};
  } finally { db.close(); }
}

// Синхронний контракт редактора. Читання з пам’яті, події лише після COMMIT у PostgreSQL.
class PgStore extends JsonStore {
  constructor(dir,url,importLegacy=true,onDisconnect) {
    super(dir,null,{readOnly:true,memory:true});
    this.kind="postgres";
    this.data=Object.create(null);
    const {port1,port2}=new MessageChannel();
    this.port=port1;
    this.worker=new Worker(require.resolve("./pg-worker"),{workerData:{url,port:port2},transferList:[port2],execArgv:[]});
    this.disconnected=()=>{
      if (this.failed) return;
      this.failed=true;
      onDisconnect?.();
    };
    this.worker.on("error",this.disconnected);
    this.worker.on("exit",this.disconnected);
    this.worker.on("message",msg=>{ if(msg==="disconnected") this.disconnected(); });
    try {
      const snapshot=this.call("start",importLegacy ? legacySnapshot(dir) : null);
      this.seq=this.ringFloor=snapshot.seq;
      this.revs=new Map(snapshot.revs);
      for(const row of snapshot.docs) this._apply(row.col,row.id,"set",row.body);
    } catch(e) {this.worker.terminate(); throw e;}
  }
  call(action,args) {
    if(this.failed) throw Error("Перезапустіть Studio після збою PostgreSQL");
    const signal=new SharedArrayBuffer(4);
    this.port.postMessage({action,args,signal});
    if(Atomics.wait(new Int32Array(signal),0,0,30000)==="timed-out") {
      this.disconnected();
      this.worker.terminate();
      throw Error("PostgreSQL не підтвердив запис Studio вчасно");
    }
    const msg=receiveMessageOnPort(this.port)?.message;
    if(!msg || msg.error) throw Error("Помилка PostgreSQL у Studio: "+(msg?.error || "відсутня відповідь"));
    return msg.result;
  }
  applyOps(ops,meta) {
    const staged=this._stage(ops);
    if (!staged.length) return [];
    const rows=new Map(), revs=new Map(), events=[];
    const at=Date.now();
    let link;
    for(const s of staged) {
      const seq=this.seq+events.length+1;
      const pid=projectOf(s.c,s.i);
      if(pid && !meta?.norev) revs.set(pid,seq);
      if(s.c==="projects" && s.o==="set" && !this.get(s.c,s.i)) {
        if(!meta?.wikiLink) throw Error("Для нової схеми потрібен простір");
        link={...meta.wikiLink,id:s.i};
      }
      rows.set(s.c+"\0"+s.i,{col:s.c,id:s.i,body:s.d});
      events.push({seq,col:s.c,id:s.i,op:s.o,data:s.d,meta,at});
    }
    this.call("write",{seq:this.seq,count:events.length,rows:[...rows.values()],revs:[...revs],link});
    this.seq+=events.length;
    for(const s of staged) this._apply(s.c,s.i,s.o,s.d);
    this._emitAll(events);
    return events;
  }
  compact() {}
  replaceAll() {throw Error("Відновлюйте Studio разом із PostgreSQL через архів вікі");}
  close() {
    try { if(!this.failed) this.call("close"); }
    finally {this.port.close(); this.worker.terminate(); this.failed=true;}
  }
}
module.exports={PgStore};

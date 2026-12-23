"use strict";
// Окреме з’єднання на весь час життя Studio. Блокування захищає локальний знімок від другого писача.
const { workerData, parentPort } = require("node:worker_threads");
const { Client } = require("pg");
const { port, url } = workerData;
const client = new Client({connectionString: url, application_name:"wikirazom-studio",
  connectionTimeoutMillis:5000, statement_timeout:10000, lock_timeout:4000});
const sql = (text, args) => client.query(text, args);
let failed = false;
let closing = false;
function disconnected() {
  if (!closing && !failed) parentPort.postMessage("disconnected");
  failed = true;
}
client.on("error", disconnected);
client.on("end", disconnected);

async function start(legacy) {
  await client.connect();
  const lock = await sql("SELECT pg_try_advisory_lock(727001019) AS ok");
  if (!lock.rows[0].ok) throw Error("Studio цієї бази вже працює");
  await sql("BEGIN");
  await sql("CREATE TABLE IF NOT EXISTS studio_docs(col text NOT NULL,id text NOT NULL,body jsonb NOT NULL,PRIMARY KEY(col,id))");
  await sql("CREATE TABLE IF NOT EXISTS studio_state(singleton boolean PRIMARY KEY CHECK(singleton),seq bigint NOT NULL)");
  await sql("CREATE TABLE IF NOT EXISTS studio_revs(pid text PRIMARY KEY,seq bigint NOT NULL)");
  const first = await sql("INSERT INTO studio_state VALUES(true,$1) ON CONFLICT DO NOTHING RETURNING seq",[legacy?.seq || 0]);
  if (first.rowCount && legacy) {
    if (legacy.docs.length) await put(legacy.docs);
    await revisions(legacy.revs);
    const n = await sql("SELECT count(*)::int n FROM studio_docs");
    if (n.rows[0].n !== legacy.docs.length) throw Error("Кількість документів не збігається");
  }
  await sql("COMMIT");
  return {seq:Number((await sql("SELECT seq FROM studio_state")).rows[0].seq),
    docs:(await sql("SELECT col,id,body FROM studio_docs")).rows,
    revs:(await sql("SELECT pid,seq FROM studio_revs")).rows.map(r=>[r.pid,Number(r.seq)])};
}
async function put(rows) {
  await sql("INSERT INTO studio_docs SELECT * FROM jsonb_to_recordset($1) AS r(col text,id text,body jsonb) ON CONFLICT(col,id) DO UPDATE SET body=excluded.body",[JSON.stringify(rows)]);
}
async function revisions(rows) {
  if(rows.length) await sql("INSERT INTO studio_revs SELECT * FROM unnest($1::text[],$2::bigint[]) ON CONFLICT(pid) DO UPDATE SET seq=excluded.seq",[rows.map(r=>r[0]),rows.map(r=>r[1])]);
}
async function write({seq, count, rows, revs, link}) {
  // Одне атомарне звернення для запису документів. Усі зміни залежать від
  // успішної перевірки версії, помилка будь-якого INSERT відкочує весь запит.
  if (rows.every(row => row.body !== undefined)) {
    const result = await sql(`WITH changed AS (
      UPDATE studio_state SET seq=seq+$1 WHERE seq=$2 RETURNING seq
    ), docs AS (
      INSERT INTO studio_docs(col,id,body)
      SELECT r.col,r.id,r.body FROM changed CROSS JOIN jsonb_to_recordset($3) AS r(col text,id text,body jsonb)
      ON CONFLICT(col,id) DO UPDATE SET body=excluded.body
    ), revisions AS (
      INSERT INTO studio_revs(pid,seq)
      SELECT r.pid,r.rev FROM changed CROSS JOIN unnest($4::text[],$5::bigint[]) AS r(pid,rev)
      ON CONFLICT(pid) DO UPDATE SET seq=excluded.seq
    ), linked AS (
      INSERT INTO studio_projects(project_id,space_id,created_by)
      SELECT $6::text,$7::text,$8::text FROM changed WHERE $6::text IS NOT NULL
    ) SELECT seq FROM changed`, [
      count,seq,JSON.stringify(rows),revs.map(r=>r[0]),revs.map(r=>r[1]),
      link?.id,link?.spaceId,link?.createdBy
    ]);
    if (!result.rowCount) throw Error("Версія сховища Studio змінилася");
    return;
  }
  await sql("BEGIN");
  const updated = await sql("UPDATE studio_state SET seq=seq+$1 WHERE seq=$2 RETURNING seq",[count,seq]);
  if (!updated.rowCount) throw Error("Версія сховища Studio змінилася");
  const save = rows.filter(r=>r.body !== undefined);
  const remove = rows.filter(r=>r.body === undefined);
  if (save.length) await put(save);
  if (remove.length) {
    await sql("DELETE FROM studio_docs d USING jsonb_to_recordset($1) AS r(col text,id text) WHERE d.col=r.col AND d.id=r.id",[JSON.stringify(remove)]);
    const ids = remove.filter(r=>r.col==="projects").map(r=>r.id);
    if (ids.length) await sql("DELETE FROM studio_projects WHERE project_id=ANY($1::text[])",[ids]);
  }
  if(link) await sql("INSERT INTO studio_projects(project_id,space_id,created_by) VALUES($1,$2,$3)",[link.id,link.spaceId,link.createdBy]);
  await revisions(revs);
  await sql("COMMIT");
}
port.on("message", async ({signal, action, args}) => {
  const state = new Int32Array(signal);
  try {
    if (failed) throw Error("З’єднання втрачено");
    let result;
    if (action === "start") result = await start(args);
    else if (action === "close") { closing = true; await client.end(); }
    else if (action === "probe") { await sql("SELECT 1"); result = true; }
    else result = await write(args);
    port.postMessage({result});
  } catch (err) {
    try { await sql("ROLLBACK"); } catch { disconnected(); }
    port.postMessage({error:err.code || "STUDIO_PG_ERROR"});
  } finally {
    Atomics.store(state,0,1);
    Atomics.notify(state,0);
  }
});

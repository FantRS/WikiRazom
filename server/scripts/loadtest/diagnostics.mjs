import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const {db, timeline, pg} of report.steps) {
  const peak = key => Math.max(0, ...timeline.map(row => key(row) ?? 0));
  console.log("Load diagnostics", JSON.stringify({
    pool: db?.poolMax, waitingMax: peak(r => r.pool?.waiting),
    gcMaxMs: peak(r => r.gcMaxMs), cpuMax: peak(r => r.cpuPct),
    timings: db?.timings, sql: pg?.statements?.slice(0, 5).map(({calls, meanMs, totalMs}) => ({calls, meanMs, totalMs}))
  }));
}

import { join, resolve } from "node:path";
import { plan } from "./git-guides.mjs";

const root = resolve(import.meta.dirname, "../..");
const { commit, guides } = plan(root,join(root,"docs","internal","git-guides"));
console.log(JSON.stringify({commit, guides:guides.map(({key, reviewed, stale})=>({key,reviewed,stale}))},null,2));
if (guides.some(g=>g.stale.length)) process.exitCode=2;

/* Фоновий потік автовкладки: dagre рахує координати великих схем, не блокуючи редактор */
"use strict";
importScripts("dagre.min.js");
function runDagre(spec) {
  const g = new dagre.graphlib.Graph({multigraph: true});
  g.setGraph(spec.opts); g.setDefaultEdgeLabel(() => ({}));
  for (const [id, w, h] of spec.nodes) g.setNode(id, {width: w, height: h});
  spec.edges.forEach(([a, b, lw], k) => g.setEdge(a, b, lw ? {width: lw, height: 26, labelpos: "c"} : {}, "k" + k));
  dagre.layout(g);
  const out = {}; for (const [id] of spec.nodes) { const q = g.node(id); out[id] = [q.x, q.y]; } return out;
}
self.onmessage = ev => {
  const {id, specs} = ev.data || {};
  try { self.postMessage({id, ok: true, out: specs.map(runDagre)}); }
  catch (e) { self.postMessage({id, ok: false, error: String(e && e.message || e)}); }
};

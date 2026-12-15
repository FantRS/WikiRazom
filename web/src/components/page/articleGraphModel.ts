export type LinkDirection = "incoming" | "outgoing";
export type ArticleLink = { id: string; title: string; direction: LinkDirection };
export type GraphNode = { id: string; title: string; depth: number; x: number; y: number };
export type GraphEdge = { from: string; to: string; direction: LinkDirection };
export const ARTICLE_GRAPH_MAX_NODES = 25;

/** Створює кільцеве компонування: відстані між вузлами зростають із кількістю статей. */
export function layoutArticleGraph(rootId: string, rootTitle: string, links: Map<string, ArticleLink[]>): { nodes: GraphNode[]; edges: GraphEdge[] } {
    const depths = new Map<string, number>([[rootId, 0]]);
    const titles = new Map<string, string>([[rootId, rootTitle]]);
    const edges = new Map<string, GraphEdge>();
    for (let depth = 0; depth < 2; depth++) {
        for (const [sourceId, sourceDepth] of depths) {
            if (sourceDepth !== depth) continue;
            for (const link of links.get(sourceId) ?? []) {
                if (!depths.has(link.id) && depths.size >= ARTICLE_GRAPH_MAX_NODES) continue;
                const from = link.direction === "outgoing" ? sourceId : link.id;
                const to = link.direction === "outgoing" ? link.id : sourceId;
                const key = `${from}\0${to}`;
                // Напрямок у відповідь на кореневий запит є найбільш зрозумілим для користувача.
                if (!edges.has(key)) edges.set(key, { from, to, direction: link.direction });
                if (!depths.has(link.id)) { depths.set(link.id, depth + 1); titles.set(link.id, link.title); }
            }
        }
    }
    const nodes: GraphNode[] = [...depths].map(([id, depth]) => {
        if (depths.size === 4 && ![...depths.values()].includes(2)) {
            const i = [...depths.keys()].indexOf(id);
            return { id, title: titles.get(id)!, depth, x: [50, 50, 82, 18][i], y: [53, 18, 79, 79][i] };
        }
        if (depths.size === 3 && ![...depths.values()].includes(2)) {
            const i = [...depths.keys()].indexOf(id);
            return { id, title: titles.get(id)!, depth, x: [50, 23, 77][i], y: [21, 73, 73][i] };
        }
        if (depth === 0) return { id, title: titles.get(id)!, depth, x: 50, y: 50 };
        const ring = [...depths].filter(([, d]) => depths.size > 5 ? d !== 0 : d === depth).map(([nodeId]) => nodeId);
        const index = ring.indexOf(id), radius = depths.size > 5 ? (ring.length > 14 && index % 2 ? 27 : 43) : depth === 1 ? 24 : 40;
        const angle = -Math.PI / 2 + 2 * Math.PI * index / ring.length;
        return { id, title: titles.get(id)!, depth, x: 50 + radius * Math.cos(angle), y: 50 + radius * .92 * Math.sin(angle) };
    });
    return { nodes, edges: [...edges.values()].filter(edge => depths.has(edge.from) && depths.has(edge.to)) };
}

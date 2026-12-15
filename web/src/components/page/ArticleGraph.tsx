import { useText } from "../../settings/SettingsProvider";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { ARTICLE_GRAPH_MAX_NODES, layoutArticleGraph, type ArticleLink, type GraphEdge, type GraphNode } from "./articleGraphModel";


/** Зв’язки поточної статті в межах доступу читача. */
export function ArticleGraph({ pageId, title }: { pageId: string; title: string }) {
    const ui=useText();
    const [open, setOpen] = useState(false);
    const [nodes, setNodes] = useState<GraphNode[]>([]);
    const [edges, setEdges] = useState<GraphEdge[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setError(false);
        void (async () => {
            try {
                const links = new Map<string, ArticleLink[]>();
                const rootLinks = await api.pageLinks(pageId);
                links.set(pageId, rootLinks);
                const adjacent = [...new Set(rootLinks.map(link => link.id))].filter(id => id !== pageId).slice(0, ARTICLE_GRAPH_MAX_NODES - 1);
                const rows = await Promise.all(adjacent.map(async id => [id, await api.pageLinks(id)] as const));
                for (const [id, items] of rows) links.set(id, items);
                const graph = layoutArticleGraph(pageId, title, links);
                if (!cancelled) { setNodes(graph.nodes); setEdges(graph.edges); }
            } catch { if (!cancelled) setError(true); }
            finally { if (!cancelled) setLoading(false); }
        })();
        return () => { cancelled = true; };
    }, [open, pageId, title]);

    return <section className="article-graph">
        <button type="button" className="article-graph-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
            {open ? ui("Сховати граф зв’язків","Hide link graph") : ui("Показати граф зв’язків","Show link graph")}
        </button>
        {open && <div className="article-graph-content" aria-live="polite">
            {loading && <p>Завантаження зв’язків…</p>}
            {error && <p role="status">Не вдалося завантажити граф. Перевірте доступ до сторінок і спробуйте ще раз.</p>}
            {!loading && !error && nodes.length < 2 && <p>Пов’язаних сторінок не знайдено.</p>}
            {!loading && !error && nodes.length > 1 && <>
                    <p className="article-graph-hint">Зв’язки на відстані до двох переходів · до {ARTICLE_GRAPH_MAX_NODES} доступних сторінок</p>
                <div className={nodes.length > 4 ? "article-graph-visual compact" : "article-graph-visual"} role="group" aria-label={`Граф із ${nodes.length} статей та ${edges.length} спрямованих зв’язків`}>
                    <svg className="article-graph-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                        <defs><marker id="article-graph-arrow" markerWidth="5" markerHeight="5" refX="2.5" refY="2.5" orient="auto"><path d="M0,0 L5,2.5 L0,5 z" /></marker></defs>
                        {edges.map(edge => {
                            const from = nodes.find(node => node.id === edge.from)!;
                            const to = nodes.find(node => node.id === edge.to)!;
                            const mid = (a: number, b: number) => a * .38 + b * .62;
                            return <polyline key={`${edge.from}-${edge.to}`}
                                points={`${from.x},${from.y} ${mid(from.x,to.x)},${mid(from.y,to.y)} ${to.x},${to.y}`}
                                markerMid="url(#article-graph-arrow)" />;
                        })}
                    </svg>
                    {nodes.map((node,i) => <Link title={node.title} aria-label={node.title} key={node.id} to={`/p/${encodeURIComponent(node.id)}`} className={`article-graph-node depth-${node.depth}`} style={{ left: `${node.x}%`, top: `${node.y}%` }}><span>{i+1}</span><b>{node.title}</b></Link>)}
                </div>
                <ul className="article-graph-list">{nodes.map((node,i) => <li key={node.id} className={`depth-${node.depth}`}>
                    {i+1}. {node.id === pageId ? <span aria-current="page">{node.title} · поточна стаття</span> : <Link to={`/p/${encodeURIComponent(node.id)}`}>{node.title}</Link>}
                </li>)}</ul>
            </>}
        </div>}
    </section>;
}

import { describe, expect, it } from "vitest";
import { ARTICLE_GRAPH_MAX_NODES, layoutArticleGraph, type ArticleLink } from "../../web/src/components/page/articleGraphModel.js";

describe("граф статей", () => {
    it("показує сусідів із напрямками та вузол на два переходи", () => {
        const links = new Map<string, ArticleLink[]>([
            ["center", [{ id: "neighbor", title: "Сусід", direction: "outgoing" }]],
            ["neighbor", [
                { id: "center", title: "Центр", direction: "incoming" },
                { id: "far", title: "Дальня стаття", direction: "outgoing" },
            ]],
        ]);
        const graph = layoutArticleGraph("center", "Центр", links);
        expect(graph.nodes.map(node => node.id)).toEqual(["center", "neighbor", "far"]);
        expect(graph.edges).toContainEqual({ from: "center", to: "neighbor", direction: "outgoing" });
        expect(graph.edges).toContainEqual({ from: "neighbor", to: "far", direction: "outgoing" });
        expect(graph.nodes.every(node => node.x >= 0 && node.x <= 100 && node.y >= 0 && node.y <= 100)).toBe(true);
    });

    it("обмежує граф 25 вузлами за наявності 100 сусідів та прибирає дублікати ребер", () => {
        const neighbors = Array.from({ length: 100 }, (_, index) => ({ id: `p${index}`, title: `Сторінка ${index}`, direction: "outgoing" as const }));
        const repeated = [...neighbors, neighbors[0]];
        const links = new Map<string, ArticleLink[]>([["root", repeated]]);
        const graph = layoutArticleGraph("root", "Корінь", links);
        expect(graph.nodes).toHaveLength(ARTICLE_GRAPH_MAX_NODES);
        expect(new Set(graph.nodes.map(node => node.id)).size).toBe(ARTICLE_GRAPH_MAX_NODES);
        expect(graph.edges).toHaveLength(ARTICLE_GRAPH_MAX_NODES - 1);
        expect(new Set(graph.edges.map(edge => `${edge.from}->${edge.to}`)).size).toBe(graph.edges.length);
    });
});

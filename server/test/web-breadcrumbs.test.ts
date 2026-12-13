import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { TreeNode } from "../src/contract.js";
import { SIBLING_LIMIT, collapseTrail, siblingPages } from "../../web/src/components/page/breadcrumbsModel.js";

// Breadcrumbs of the page top bar (web/src/components/page/Breadcrumbs.tsx). The sibling and collapse rules are pure and
// tested directly; the markup and the styles are checked against their sources, since no browser runs in these tests.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

function node(id: string, parentId: string | null, position: number): TreeNode {
    return {
        id,
        parentId,
        title: `Сторінка ${id}`,
        status: "published",
        position,
        level: "read",
        stale: false,
        verifiedAt: null,
        reviewIntervalDays: null,
    };
}

describe("siblingPages: the menu of a crumb lists the pages on its own level", () => {
    const nodes = [node("b", "root", 2), node("a", "root", 1), node("c", "other", 0), node("x", null, 0), node("a1", "a", 0)];

    it("lists only the pages of the given parent, in position order", () => {
        expect(siblingPages(nodes, "root", "a").map((item) => item.id)).toEqual(["a", "b"]);
        expect(siblingPages(nodes, null, "x").map((item) => item.id)).toEqual(["x"]);
    });

    it("keeps the current page in view when the level is longer than the menu", () => {
        const level = Array.from({ length: SIBLING_LIMIT + 6 }, (_, index) => node(`p${index}`, "root", index));
        const shown = siblingPages(level, "root", "p3");
        expect(shown).toHaveLength(SIBLING_LIMIT);
        expect(shown.map((item) => item.id)).toContain("p3");

        const far = siblingPages(level, "root", `p${SIBLING_LIMIT + 4}`);
        expect(far).toHaveLength(SIBLING_LIMIT);
        expect(far[far.length - 1]?.id).toBe(`p${SIBLING_LIMIT + 4}`);
    });
});

describe("collapseTrail: on phones a long trail keeps only its nearest parent in view", () => {
    const trail = ["space", "parent", "grand"];

    it("shows the whole trail on wide screens", () => {
        expect(collapseTrail(trail, false)).toEqual({ hidden: [], shown: trail });
    });

    it("moves everything but the last crumb behind the ellipsis on phones", () => {
        expect(collapseTrail(trail, true)).toEqual({ hidden: ["space", "parent"], shown: ["grand"] });
    });

    it("has nothing to hide for a single crumb, the space of a top-level page", () => {
        expect(collapseTrail(["space"], true)).toEqual({ hidden: [], shown: ["space"] });
    });
});

describe("Breadcrumbs markup: a named nav with an ordered list, and the current page marked", () => {
    const source = read("../../web/src/components/page/Breadcrumbs.tsx");

    it("is a navigation landmark named for the path, with an ordered list of crumbs", () => {
        expect(source).toContain('<nav aria-label="Навігація шляхом"');
        expect(source).toContain('<ol className="crumbs-list">');
    });

    it("marks the current page with aria-current and does not make it a link", () => {
        expect(source).toContain('aria-current="page"');
        expect(source).not.toMatch(/crumbs-current[^>]*>\s*<Link/);
    });

    it("uses its own component, not the Mantine Breadcrumbs", () => {
        expect(source).not.toMatch(/from "@mantine\/core"[^\n]*Breadcrumbs/);
    });

    it("is the only breadcrumb block of the page top bar", () => {
        const page = read("../../web/src/pages/PagePage.tsx");
        expect(page).toContain('import { Breadcrumbs } from "../components/page/Breadcrumbs";');
        expect(page).not.toMatch(/from "@mantine\/core"[^\n]*Breadcrumbs/);
        expect(page).not.toContain("page-crumb\"");
    });
});

describe("styles of the new surfaces: tokens only", () => {
    it("palette and breadcrumbs CSS use no hex colours", () => {
        for (const path of ["../../web/src/styles/palette.css", "../../web/src/styles/breadcrumbs.css"]) {
            expect(read(path)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        }
    });
});

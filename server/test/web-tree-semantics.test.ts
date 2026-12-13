import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source-level checks for the sidebar page tree's accessibility contract (WAI-ARIA tree pattern). The page list is a
// labelled navigation landmark that wraps one role=tree; each row is a treeitem with its level, position and expanded
// state, and its keys are handled by PageTree (the arrow keys, Home, End and Enter, see tree/treeKeys.ts). Rows and
// children are checked here; the key mapping itself is tested in web-tree-keys.test.ts.
const componentsRoot = fileURLToPath(new URL("../../web/src/components/", import.meta.url));

const treeSources: Array<[string, string]> = [
    ["PageTree.tsx", readFileSync(join(componentsRoot, "PageTree.tsx"), "utf8")],
    ...readdirSync(join(componentsRoot, "tree"))
        .filter((name) => /\.tsx?$/.test(name))
        .map((name): [string, string] => [`tree/${name}`, readFileSync(join(componentsRoot, "tree", name), "utf8")]),
];

/** Every explicit role attribute in a source file, whether written as role="x", role='x' or role={"x"}. */
function rolesIn(text: string): string[] {
    return [...text.matchAll(/(?<![\w-])role\s*=\s*\{?\s*["']([\w-]+)["']/g)].map((match) => match[1]);
}

const source = (name: string): string => treeSources.find(([file]) => file === name)?.[1] ?? "";

describe("sidebar page tree semantics", () => {
    it("found the tree sources", () => {
        expect(treeSources.length).toBeGreaterThanOrEqual(5);
    });

    it.each(treeSources)("%s declares only the tree roles of the pattern", (_name, text) => {
        const allowed = ["tree", "treeitem", "group"];
        const used = rolesIn(text).filter((role) => role.startsWith("tree") || role === "group");
        expect(used.filter((role) => !allowed.includes(role))).toEqual([]);
    });

    it("renders the page list as a labelled navigation landmark around one tree", () => {
        const pageTree = source("PageTree.tsx");
        const navOpen = pageTree.match(/<nav\b[^>]*>/);
        expect(navOpen?.[0]).toMatch(/className="page-tree"/);
        expect(navOpen?.[0]).toMatch(/aria-label="[^"]+"/);
        expect(pageTree).toMatch(/<\/nav>/);
        expect(pageTree).toMatch(/<div role="tree" aria-label="[^"]+" onKeyDown=\{onTreeKeyDown\}>/);
    });

    it("gives every row the treeitem attributes: level, position, size, selection and a name from its title", () => {
        const row = source("tree/TreeRow.tsx");
        expect(row).toMatch(/role="treeitem"/);
        expect(row).toMatch(/aria-level=\{depth \+ 1\}/);
        expect(row).toMatch(/aria-posinset=\{position\}/);
        expect(row).toMatch(/aria-setsize=\{setSize\}/);
        expect(row).toMatch(/aria-selected=\{isActive\}/);
        expect(row).toMatch(/aria-labelledby=\{titleId\}/);
        expect(row).toMatch(/aria-expanded=\{hasChildren \? isOpen : undefined\}/);
    });

    it("keeps one Tab stop in the tree (roving tabindex) and leaves the links and chevrons out of the Tab order", () => {
        const row = source("tree/TreeRow.tsx");
        expect(row).toMatch(/tabIndex=\{node\.id === tabStopId \? 0 : -1\}/);
        expect(row.match(/tabIndex=\{-1\}/g)?.length).toBeGreaterThanOrEqual(2);
    });

    it("wraps the children of an open row in a group", () => {
        const branch = source("tree/TreeBranch.tsx");
        expect(branch).toMatch(/role="group"/);
    });

    it("keeps the expand/collapse button's name constant and reports state with aria-expanded", () => {
        const row = source("tree/TreeRow.tsx");
        expect(row).toMatch(/aria-expanded=\{isOpen\}/);
        expect(row).not.toMatch(/aria-label=\{isOpen/);
        expect(row).not.toMatch(/Згорнути|Розгорнути/);
    });
});

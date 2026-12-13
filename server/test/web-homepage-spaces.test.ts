/**
 * Creating a space from the home page (web/src/pages/HomePage.tsx). The sidebar's "Простори" list refetches only when the
 * tree revision changes, so the create path must bump it as well as reload the home page's own list. The browser is not
 * available here, so the wiring is checked against the source.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("../../web/src/pages/HomePage.tsx", import.meta.url)), "utf8");

describe("creating a space from the home page", () => {
    it("reads bumpTree from the space context", () => {
        expect(source).toMatch(/import \{ useSpaceContext \} from "\.\.\/components\/SpaceContext";/);
        expect(source).toMatch(/const \{ bumpTree \} = useSpaceContext\(\);/);
    });

    it("bumps the tree after a save, and still reloads the home page's own list", () => {
        const modal = source.match(/<SpaceFormModal[\s\S]*?\/>/)?.[0];
        expect(modal).toBeDefined();
        expect(modal).toMatch(/spaces\.reload\(\)/);
        expect(modal).toMatch(/bumpTree\(\)/);
    });
});

// @vitest-environment jsdom
// Клавіатуру й ARIA перевіряє check-browser.py у Chrome. Тут моделюємо порядок відповідей API.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type SpaceDto, type TreeNode } from "../../web/src/api.js";
import { SpaceProvider, useSpaceContext } from "../../web/src/components/SpaceContext.js";

const space = (id: string) => ({ id } as SpaceDto);
const nodes = (id: string) => [{ id } as TreeNode];
let root: Root;
let state: ReturnType<typeof useSpaceContext>;

function Reader() {
    state = useSpaceContext();
    return createElement("span", null, state.treeCache?.nodes[0]?.id);
}

describe("Спільне дерево активного простору", () => {
    beforeEach(async () => {
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        root = createRoot(document.createElement("div"));
        await act(async () => root.render(createElement(SpaceProvider, {
            children: [createElement(Reader, {key: "menu"}), createElement(Reader, {key: "cards"})],
        })));
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("завантажує один раз для двох споживачів і оновлює за ревізією", async () => {
        const load = vi.spyOn(api, "getTree").mockResolvedValueOnce(nodes("one")).mockResolvedValueOnce(nodes("new"));
        await act(async () => state.setSpace(space("a")));
        await act(async () => state.setSpace(space("a")));
        expect(load).toHaveBeenCalledTimes(1);
        await act(async () => state.replaceNodes(nodes("moved")));
        expect(state.treeCache?.nodes).toEqual(nodes("moved"));
        await act(async () => state.bumpTree());
        expect(load).toHaveBeenCalledTimes(2);
        expect(state.treeCache?.nodes).toEqual(nodes("new"));
    });

    it("оновлює дерево один раз при поверненні до вкладки", async () => {
        const load = vi.spyOn(api, "getTree").mockResolvedValueOnce(nodes("one")).mockResolvedValueOnce([]);
        await act(async () => state.setSpace(space("a")));
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
        expect(load).toHaveBeenCalledTimes(1);
        visibility.mockReturnValue("visible");
        await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
        expect(load).toHaveBeenCalledTimes(2);
        expect(state.treeCache?.nodes).toEqual([]);
    });

    it("при зміні простору ігнорує стару відповідь та відкат перетягування", async () => {
        let finishA!: (value: TreeNode[]) => void;
        let finishB!: (value: TreeNode[]) => void;
        vi.spyOn(api, "getTree").mockResolvedValueOnce(nodes("a"))
            .mockReturnValueOnce(new Promise(resolve => { finishA = resolve; }))
            .mockReturnValueOnce(new Promise(resolve => { finishB = resolve; }));
        await act(async () => state.setSpace(space("a")));
        const rollback = state.replaceNodes;
        await act(async () => state.bumpTree());
        await act(async () => state.setSpace(space("b")));
        expect(state.treeCache).toBeNull();
        await act(async () => rollback(nodes("old")));
        await act(async () => finishB(nodes("b")));
        await act(async () => finishA(nodes("late")));
        expect(state.treeCache).toEqual({spaceId: "b", nodes: nodes("b")});
    });

    it("при відмові доступу приховує старе дерево та дозволяє повторити запит", async () => {
        let retry!: (value: TreeNode[]) => void;
        vi.spyOn(api, "getTree").mockResolvedValueOnce(nodes("private"))
            .mockRejectedValueOnce(new Error("403"))
            .mockReturnValueOnce(new Promise(resolve => { retry = resolve; }));
        await act(async () => state.setSpace(space("a")));
        await act(async () => state.bumpTree());
        expect(state.treeCache).toBeNull();
        expect(state.treeError).toBeInstanceOf(Error);
        await act(async () => state.reloadTree());
        expect(state.treeCache).toBeNull();
        await act(async () => retry([]));
        expect(state.treeError).toBeUndefined();
        expect(state.treeCache?.nodes).toEqual([]);
    });
});

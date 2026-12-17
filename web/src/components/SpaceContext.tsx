import { createContext, useEffect, useLayoutEffect, useRef, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { api, type SpaceDto, type TreeNode } from "../api";
import { useAsync } from "../hooks";

/** Tree shared by the sidebar, space overview and page; lets the page header show its title before the page itself arrives. */
export interface TreeCache {
    spaceId: string;
    nodes: TreeNode[];
}

interface SpaceValue {
    /** The space the user is currently working in; drives the sidebar page tree. */
    space: SpaceDto | null;
    setSpace: (space: SpaceDto | null) => void;
    /** Incremented after any change that alters the page tree (create, move, delete, rename). */
    treeRev: number;
    bumpTree: () => void;
    treeCache: TreeCache | null;
    treeError: unknown;
    reloadTree: () => void;
    replaceNodes: (nodes: TreeNode[]) => void;
    /** Incremented after a diagram is created, so the space page and the sidebar reload their lists. */
    diagramRev: number;
    bumpDiagrams: () => void;
    /** Incremented after a proposal is created, accepted, rejected or withdrawn, so the sidebar's open-proposals badge refetches. */
    proposalRev: number;
    bumpProposals: () => void;
}

const SpaceContext = createContext<SpaceValue | null>(null);

export function SpaceProvider({ children }: { children: ReactNode }) {
    const [space, setSpace] = useState<SpaceDto | null>(null);
    const [treeRev, setTreeRev] = useState(0);
    const [diagramRev, setDiagramRev] = useState(0);
    const [proposalRev, setProposalRev] = useState(0);
    const spaceId = space?.id;
    const { data, error: treeError, reload: reloadTree, setData } = useAsync(
        spaceId ? async () => ({ spaceId, nodes: await api.getTree(spaceId) }) : null,
        [spaceId, treeRev],
        { clearOnError: true },
    );
    // Інший користувач міг змінити сторінки або доступ, поки вкладка була прихована.
    useEffect(() => {
        if (!spaceId) return;
        const onVisible = () => {
            if (document.visibilityState === "visible") reloadTree();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => document.removeEventListener("visibilitychange", onVisible);
    }, [spaceId, reloadTree]);
    // Під час переходу useAsync зберігає попередні дані. Не показуємо їх в іншому просторі.
    const treeCache = data && data.spaceId === spaceId && !treeError ? data : null;
    // Відкат перетягування зі старого простору не повинен перервати новий запит.
    const currentSpace = useRef(spaceId);
    useLayoutEffect(() => { currentSpace.current = spaceId; }, [spaceId]);
    const replaceNodes = useCallback((nodes: TreeNode[]) => {
        if (spaceId && currentSpace.current === spaceId) setData(previous => previous.spaceId === spaceId ? { spaceId, nodes } : previous);
    }, [setData, spaceId]);
    const bumpTree = useCallback(() => setTreeRev((rev) => rev + 1), []);
    const bumpDiagrams = useCallback(() => setDiagramRev((rev) => rev + 1), []);
    const bumpProposals = useCallback(() => setProposalRev((rev) => rev + 1), []);

    const value = useMemo<SpaceValue>(
        () => ({ space, setSpace, treeRev, bumpTree, treeCache, treeError, reloadTree, replaceNodes, diagramRev, bumpDiagrams, proposalRev, bumpProposals }),
        [space, treeRev, bumpTree, treeCache, treeError, reloadTree, replaceNodes, diagramRev, bumpDiagrams, proposalRev, bumpProposals],
    );
    return <SpaceContext.Provider value={value}>{children}</SpaceContext.Provider>;
}

export function useSpaceContext(): SpaceValue {
    const value = useContext(SpaceContext);
    if (!value) throw new Error("useSpaceContext must be used inside SpaceProvider");
    return value;
}

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { SpaceDto, TreeNode } from "../api";

/** Last tree loaded by the sidebar; lets the page header show its title before the page itself arrives. */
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
    setTreeCache: (cache: TreeCache) => void;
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
    const [treeCache, setTreeCache] = useState<TreeCache | null>(null);
    const bumpTree = useCallback(() => setTreeRev((rev) => rev + 1), []);
    const bumpDiagrams = useCallback(() => setDiagramRev((rev) => rev + 1), []);
    const bumpProposals = useCallback(() => setProposalRev((rev) => rev + 1), []);

    const value = useMemo<SpaceValue>(
        () => ({ space, setSpace, treeRev, bumpTree, treeCache, setTreeCache, diagramRev, bumpDiagrams, proposalRev, bumpProposals }),
        [space, treeRev, bumpTree, treeCache, diagramRev, bumpDiagrams, proposalRev, bumpProposals],
    );
    return <SpaceContext.Provider value={value}>{children}</SpaceContext.Provider>;
}

export function useSpaceContext(): SpaceValue {
    const value = useContext(SpaceContext);
    if (!value) throw new Error("useSpaceContext must be used inside SpaceProvider");
    return value;
}

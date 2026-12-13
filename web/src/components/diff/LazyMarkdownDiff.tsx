import { lazy, Suspense, type ComponentProps } from "react";
import { LoadingLines } from "../Common";

/**
 * The diff engine ships with a full syntax highlighter, so it is loaded the first time a diff is shown,
 * not with every page (the history tab sits in the page route).
 */
const MarkdownDiffImpl = lazy(() => import("../MarkdownDiff").then((module) => ({ default: module.MarkdownDiff })));

export function LazyMarkdownDiff(props: ComponentProps<typeof MarkdownDiffImpl>) {
    return (
        <Suspense fallback={<LoadingLines rows={4} />}>
            <MarkdownDiffImpl {...props} />
        </Suspense>
    );
}

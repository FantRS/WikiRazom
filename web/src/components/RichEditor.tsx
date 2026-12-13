import { lazy, Suspense } from "react";
import { Skeleton } from "@mantine/core";
import type { BlockEditorProps, RichEditorHandle } from "./BlockEditor";

export type { RichEditorHandle };

/** BlockNote is large, so it is loaded the first time a page is viewed or edited. */
const BlockEditor = lazy(() => import("./BlockEditor").then((module) => ({ default: module.BlockEditor })));

/** Markdown viewer and editor for pages. Shows a skeleton while the editor code loads. */
export function RichEditor(props: BlockEditorProps) {
    return (
        <Suspense fallback={<Skeleton height={200} radius="md" />}>
            <BlockEditor {...props} />
        </Suspense>
    );
}

import { useCallback, type MutableRefObject } from "react";
import { Button, Group } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconCircleCheck } from "@tabler/icons-react";
import { api, type TreeNode } from "../../api";
import { notifyError, notifySuccess } from "../../notify";
import { applyMove, type MoveRequest } from "./treeModel";

/** How long the "Скасувати" offer stays on screen. */
const UNDO_MS = 6000;

interface Options {
    /** The tree as the sidebar shows it now; kept current here so back-to-back moves build on each other. */
    latest: MutableRefObject<TreeNode[]>;
    replaceNodes: (nodes: TreeNode[]) => void;
    bumpTree: () => void;
}

/**
 * Moves a page with the change shown at once. A failed save restores the tree before the move, reports the error and
 * reloads; a saved move reloads the tree so the sidebar, breadcrumbs and page header agree with the server.
 */
export function useTreeMove({ latest, replaceNodes, bumpTree }: Options) {
    const save = useCallback(
        async (request: MoveRequest): Promise<boolean> => {
            const snapshot = latest.current;
            const next = applyMove(snapshot, request);
            latest.current = next;
            replaceNodes(next);
            try {
                await api.movePage(request.id, request.parentId, request.index);
            } catch (error) {
                latest.current = snapshot;
                replaceNodes(snapshot);
                bumpTree();
                notifyError(error, "Не вдалося перемістити сторінку");
                return false;
            }
            bumpTree();
            return true;
        },
        [latest, replaceNodes, bumpTree],
    );

    /** Moves a page and offers a toast whose "Скасувати" puts it back where it was (`back`). */
    const move = useCallback(
        async (request: MoveRequest, back: MoveRequest): Promise<void> => {
            if (!(await save(request))) return;
            const id = `tree-move-${Date.now()}`;
            const undo = async () => {
                notifications.hide(id);
                if (await save(back)) notifySuccess("Сторінку повернено на попереднє місце", "Скасовано");
            };
            notifications.show({
                id,
                radius: "md",
                withBorder: true,
                color: "green",
                icon: <IconCircleCheck size={18} />,
                closeButtonProps: { "aria-label": "Закрити повідомлення" },
                autoClose: UNDO_MS,
                title: "Сторінку переміщено",
                message: (
                    <Group justify="flex-end" gap="sm">
                        <Button size="xs" variant="light" onClick={() => void undo()}>
                            Скасувати
                        </Button>
                    </Group>
                ),
            });
        },
        [save],
    );

    return { move };
}

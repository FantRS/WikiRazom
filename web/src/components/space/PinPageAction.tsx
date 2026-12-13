import { useState } from "react";
import { Menu } from "@mantine/core";
import { IconPin, IconPinnedOff } from "@tabler/icons-react";
import { api, ApiError } from "../../api";
import { useMe } from "../AuthContext";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess, notifyWarning } from "../../notify";
import { MAX_PINNED } from "./PinnedPagesModal";

interface PinPageActionProps {
    pageId: string;
    spaceId: string;
}

/**
 * Menu item of a page: pin it to the space's showcase, or unpin it. Only a workspace admin sees it, the same rule as the
 * space settings. The space is read when the menu opens, so the label always matches the saved pins.
 */
export function PinPageAction({ pageId, spaceId }: PinPageActionProps) {
    const me = useMe();
    const [busy, setBusy] = useState(false);
    const space = useAsync(me.isAdmin ? () => api.getSpace(spaceId) : null, [spaceId, me.isAdmin]);
    if (!me.isAdmin) return null;

    const pins = space.data?.pinnedPageIds ?? [];
    const pinned = pins.includes(pageId);

    const toggle = async () => {
        if (!space.data) return;
        if (!pinned && pins.length >= MAX_PINNED) {
            notifyWarning(`Можна закріпити не більше ${MAX_PINNED} сторінок. Відкріпіть одну, щоб додати іншу`, "Закріплено максимум");
            return;
        }
        const next = pinned ? pins.filter((id) => id !== pageId) : [...pins, pageId];
        setBusy(true);
        try {
            space.setData(await api.updateSpace(spaceId, { pinnedPageIds: next, expectedPinnedPageIds: pins }));
            notifySuccess(pinned ? "Сторінку відкріплено від простору" : "Сторінку закріплено в просторі");
        } catch (error) {
            if (error instanceof ApiError && error.status === 409) {
                // Another admin pinned meanwhile: show the current list, so the next click starts from it.
                notifyWarning("Закріплені сторінки щойно змінив інший адміністратор. Спробуйте ще раз.", "Список змінився");
                try {
                    space.setData(await api.getSpace(spaceId));
                } catch {
                    // The notice already says what to do.
                }
            } else {
                notifyError(error, pinned ? "Не вдалося відкріпити сторінку" : "Не вдалося закріпити сторінку");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <Menu.Item
            leftSection={pinned ? <IconPinnedOff size={16} /> : <IconPin size={16} />}
            disabled={!space.data || busy}
            onClick={() => void toggle()}
        >
            {pinned ? "Відкріпити" : "Закріпити в просторі"}
        </Menu.Item>
    );
}

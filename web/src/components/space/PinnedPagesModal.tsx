import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ActionIcon, Button, Checkbox, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconSearch } from "@tabler/icons-react";
import { api, ApiError, type SpaceDto, type TreeNode } from "../../api";
import { ErrorAlert, LoadingLines } from "../Common";
import { notifyError, notifySuccess, notifyWarning } from "../../notify";
import { PageEmoji } from "../page/PageEmoji";

/** Pinned pages per space. The server refuses more (services.ts, MAX_PINNED). */
export const MAX_PINNED = 6;

interface PinnedPagesModalProps {
    opened: boolean;
    onClose: () => void;
    space: SpaceDto;
    /** Readable pages of the space from the tree; undefined while the tree loads or when it failed. */
    pages: TreeNode[] | undefined;
    /** Why the tree did not load; with pages undefined the picker shows it and a retry. */
    pagesError?: unknown;
    onRetryPages?: () => void;
    /** Receives the saved space, so the header and the showcase update without a reload. */
    onSaved: (space: SpaceDto) => void;
}

/**
 * "Почніть тут" picker: choose up to six pages from the space, put them in order with the arrows, and save. The order of
 * the saved list is the order of the cards.
 */
export function PinnedPagesModal({ opened, onClose, space, pages, pagesError, onRetryPages, onSaved }: PinnedPagesModalProps) {
    const [picked, setPicked] = useState<string[]>([]);
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);

    // The picks start from the saved list when the dialog opens. A space object that changes while it is open (saved
    // elsewhere, or refetched) must not drop what the person has picked, so the effect does not depend on it.
    useEffect(() => {
        if (!opened) return;
        setPicked(space.pinnedPageIds ?? []);
        setQuery("");
    }, [opened]);

    const byId = useMemo(() => new Map((pages ?? []).map((page) => [page.id, page])), [pages]);
    const needle = query.trim().toLowerCase();
    const shown = (pages ?? []).filter((page) => needle === "" || (page.title || "Без назви").toLowerCase().includes(needle));
    const unchanged = sameList(picked, space.pinnedPageIds ?? []);
    const full = picked.length >= MAX_PINNED;

    const setChecked = (id: string, checked: boolean) => {
        setPicked((prev) => {
            if (checked) return prev.includes(id) || prev.length >= MAX_PINNED ? prev : [...prev, id];
            return prev.filter((x) => x !== id);
        });
    };

    const move = (index: number, delta: -1 | 1) => {
        setPicked((prev) => {
            const target = index + delta;
            if (target < 0 || target >= prev.length) return prev;
            const next = [...prev];
            [next[index], next[target]] = [next[target], next[index]];
            return next;
        });
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (unchanged || busy) return;
        setBusy(true);
        try {
            // The list the picker started from: the server refuses the save when another admin changed it meanwhile.
            const saved = await api.updateSpace(space.id, { pinnedPageIds: picked, expectedPinnedPageIds: space.pinnedPageIds ?? [] });
            notifySuccess("Закріплені сторінки збережено");
            onSaved(saved);
            onClose();
        } catch (error) {
            if (error instanceof ApiError && error.status === 409) {
                // Take the list as it is now, keep the person's marks, and let them look and save again.
                notifyWarning("Закріплені сторінки щойно змінив інший адміністратор. Перевірте список і збережіть ще раз.", "Список змінився");
                try {
                    onSaved(await api.getSpace(space.id));
                } catch {
                    // The notice above already says what to do; a failed refresh changes nothing else.
                }
            } else {
                notifyError(error, "Не вдалося зберегти закріплені сторінки");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Почніть тут" centered size="lg">
            <form onSubmit={(event) => void submit(event)}>
                <Stack gap="sm">
                    <Text size="sm" c="var(--app-text-muted)">
                        Оберіть до {MAX_PINNED} сторінок, з яких варто почати. Вони з'являться першими, у цьому порядку. Чернетку на
                        вітрині бачить лише її власник.
                    </Text>

                    <TextInput
                        aria-label="Пошук сторінок"
                        placeholder="Пошук сторінки"
                        leftSection={<IconSearch size={16} stroke={1.7} />}
                        value={query}
                        onChange={(event) => setQuery(event.currentTarget.value)}
                    />

                    <div className="pin-picker-list" role="group" aria-label="Сторінки простору">
                        {pages === undefined && pagesError !== undefined ? (
                            <div className="pin-picker-pad">
                                <ErrorAlert error={pagesError} title="Не вдалося завантажити сторінки" />
                                {onRetryPages && (
                                    <Button variant="default" size="sm" type="button" mt={8} onClick={onRetryPages}>
                                        Повторити
                                    </Button>
                                )}
                            </div>
                        ) : pages === undefined ? (
                            <div className="pin-picker-pad">
                                <LoadingLines rows={4} />
                            </div>
                        ) : shown.length === 0 ? (
                            <Text size="sm" c="var(--app-text-muted)" className="pin-picker-pad">
                                {pages.length === 0 ? "У просторі ще немає сторінок." : "Нічого не знайдено."}
                            </Text>
                        ) : (
                            shown.map((page) => {
                                const checked = picked.includes(page.id);
                                return (
                                    <div key={page.id} className="pin-picker-row">
                                        <Checkbox
                                            checked={checked}
                                            disabled={!checked && full}
                                            onChange={(event) => setChecked(page.id, event.currentTarget.checked)}
                                            label={
                                                <span className="pin-picker-label">
                                                    {page.icon && <PageEmoji icon={page.icon} />}
                                                    <span className="pin-picker-title">{page.title || "Без назви"}</span>
                                                    {page.status === "draft" && <span className="home-draft">Чернетка</span>}
                                                </span>
                                            }
                                        />
                                    </div>
                                );
                            })
                        )}
                    </div>

                    <div>
                        <Text size="sm" fw={600} mb={8}>
                            Порядок · закріплено {picked.length} з {MAX_PINNED}
                        </Text>
                        {picked.length === 0 ? (
                            <Text size="sm" c="var(--app-text-muted)">
                                Поки жодної сторінки не закріплено.
                            </Text>
                        ) : (
                            <ol className="pin-picker-order">
                                {picked.map((id, index) => {
                                    const page = byId.get(id);
                                    return (
                                        <li key={id} className="pin-picker-order-row">
                                            <span className="pin-picker-order-index" aria-hidden>
                                                {index + 1}
                                            </span>
                                            <span className="pin-picker-order-title">
                                                {page?.icon && <PageEmoji icon={page.icon} />}
                                                <span className="pin-picker-order-text">{page?.title || "Без назви"}</span>
                                            </span>
                                            <ActionIcon
                                                variant="subtle"
                                                color="gray"
                                                size="sm"
                                                aria-label="Перемістити вгору"
                                                disabled={index === 0}
                                                onClick={() => move(index, -1)}
                                            >
                                                <IconArrowUp size={16} stroke={1.7} />
                                            </ActionIcon>
                                            <ActionIcon
                                                variant="subtle"
                                                color="gray"
                                                size="sm"
                                                aria-label="Перемістити вниз"
                                                disabled={index === picked.length - 1}
                                                onClick={() => move(index, 1)}
                                            >
                                                <IconArrowDown size={16} stroke={1.7} />
                                            </ActionIcon>
                                        </li>
                                    );
                                })}
                            </ol>
                        )}
                    </div>

                    <Group justify="flex-end" gap="xs">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button type="submit" loading={busy} disabled={unchanged}>
                            Зберегти
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

function sameList(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((id, index) => id === b[index]);
}

import { useEffect, useState, type FormEvent } from "react";
import { Button, Drawer, Group, Input, Select, Stack, TagsInput } from "@mantine/core";
import { IconMoodSmile, IconPhoto } from "@tabler/icons-react";
import { api, type PageDto, type UpdatePageInput } from "../api";
import { COVER_LABELS, coverClass, isCoverKey } from "../covers";
import { useAsync } from "../hooks";
import { isConflict, notifyConflict, notifyError, notifySuccess } from "../notify";
import { CoverPicker } from "./page/CoverPicker";
import { EmojiPicker } from "./page/EmojiPicker";

interface PageSettingsDrawerProps {
    opened: boolean;
    onClose: () => void;
    page: PageDto;
    onSaved: (page: PageDto) => void;
    onConflictReload: () => void;
}

const REVIEW_INTERVALS = [
    { value: "", label: "Немає" },
    { value: "30", label: "30 днів" },
    { value: "90", label: "90 днів" },
    { value: "180", label: "180 днів" },
    { value: "365", label: "365 днів" },
];

const STATUS_DATA = [
    { value: "draft", label: "Чернетка" },
    { value: "published", label: "Опубліковано" },
];

/** Tags, review cadence, status and owner. Only changed fields are sent. */
export function PageSettingsDrawer({ opened, onClose, page, onSaved, onConflictReload }: PageSettingsDrawerProps) {
    const directory = useAsync(opened ? () => api.directory() : null, [opened]);

    const [tags, setTags] = useState<string[]>(page.tags);
    const [reviewInterval, setReviewInterval] = useState<string>(page.reviewIntervalDays ? String(page.reviewIntervalDays) : "");
    const [status, setStatus] = useState<string>(page.status);
    const [ownerId, setOwnerId] = useState<string>(page.owner?.type === "user" && page.owner.id ? page.owner.id : "");
    const [icon, setIcon] = useState<string>(page.icon ?? "");
    const [cover, setCover] = useState<string>(page.cover ?? "");
    const [iconOpen, setIconOpen] = useState(false);
    const [coverOpen, setCoverOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    // Re-seed the form from the page each time the drawer opens, discarding unsaved edits.
    useEffect(() => {
        if (!opened) return;
        setTags(page.tags);
        setReviewInterval(page.reviewIntervalDays ? String(page.reviewIntervalDays) : "");
        setStatus(page.status);
        setOwnerId(page.owner?.type === "user" && page.owner.id ? page.owner.id : "");
        setIcon(page.icon ?? "");
        setCover(page.cover ?? "");
    }, [opened, page]);

    const ownerOptions = (directory.data?.users ?? []).map((user) => ({ value: user.id, label: user.name }));

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const input: UpdatePageInput = { baseVersion: page.version };
        const currentOwner = page.owner?.type === "user" ? page.owner.id ?? "" : "";
        const currentInterval = page.reviewIntervalDays ? String(page.reviewIntervalDays) : "";
        const cleanTags = tags.map((tag) => tag.trim()).filter(Boolean);

        if (JSON.stringify(cleanTags) !== JSON.stringify(page.tags)) input.tags = cleanTags;
        if (reviewInterval !== currentInterval) input.reviewIntervalDays = reviewInterval ? Number(reviewInterval) : null;
        if (status !== page.status) input.status = status as PageDto["status"];
        if (ownerId !== currentOwner) input.ownerId = ownerId || null;
        if (icon !== (page.icon ?? "")) input.icon = icon;
        if (cover !== (page.cover ?? "")) input.cover = cover;

        const changed = Object.keys(input).length > 1;
        if (!changed) {
            onClose();
            return;
        }

        setBusy(true);
        try {
            const updated = await api.updatePage(page.id, { ...input, message: "Оновлено налаштування" });
            notifySuccess("Налаштування збережено");
            onSaved(updated);
            onClose();
        } catch (error) {
            if (isConflict(error)) {
                onClose();
                notifyConflict(onConflictReload);
            } else {
                notifyError(error, "Не вдалося зберегти налаштування");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <Drawer opened={opened} onClose={onClose} position="right" size="md" title="Налаштування сторінки">
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TagsInput
                        label="Теги"
                        placeholder="Введіть тег і натисніть Enter"
                        value={tags}
                        onChange={setTags}
                        maxTags={20}
                        clearable
                        clearButtonProps={{ "aria-label": "Очистити теги" }}
                    />
                    <Select
                        label="Перегляд"
                        description="Як часто сторінку треба перевіряти на актуальність"
                        data={REVIEW_INTERVALS}
                        value={reviewInterval}
                        onChange={(value) => setReviewInterval(value ?? "")}
                        allowDeselect={false}
                    />
                    <Select
                        label="Статус"
                        data={STATUS_DATA}
                        value={status}
                        onChange={(value) => value && setStatus(value)}
                        allowDeselect={false}
                    />
                    <Select
                        label="Власник"
                        placeholder={directory.loading ? "Завантаження…" : "Не призначено"}
                        data={ownerOptions}
                        value={ownerId || null}
                        onChange={(value) => setOwnerId(value ?? "")}
                        searchable
                        clearable
                        clearButtonProps={{ "aria-label": "Очистити власника" }}
                        nothingFoundMessage="Нікого не знайдено"
                    />
                    <Input.Wrapper label="Іконка й обкладинка" description="Іконка видна в дереві, пошуку і стрічці. Обкладинка — банер угорі сторінки.">
                        <Group gap="sm" mt={6}>
                            <EmojiPicker opened={iconOpen} onOpenChange={setIconOpen} value={icon} onPick={setIcon} onRemove={() => setIcon("")}>
                                <Button variant="default" size="sm" leftSection={icon ? <span aria-hidden>{icon}</span> : <IconMoodSmile size={16} stroke={1.6} aria-hidden />}>
                                    {icon ? "Змінити іконку" : "Додати іконку"}
                                </Button>
                            </EmojiPicker>
                            <CoverPicker opened={coverOpen} onOpenChange={setCoverOpen} value={cover} onPick={setCover}>
                                <Button
                                    variant="default"
                                    size="sm"
                                    leftSection={isCoverKey(cover) ? <span className={`cover-swatch ${coverClass(cover)}`} aria-hidden /> : <IconPhoto size={16} stroke={1.6} aria-hidden />}
                                >
                                    {isCoverKey(cover) ? COVER_LABELS[cover] : "Додати обкладинку"}
                                </Button>
                            </CoverPicker>
                        </Group>
                    </Input.Wrapper>
                    <Group justify="flex-end" mt="md">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button type="submit" loading={busy}>
                            Зберегти
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Drawer>
    );
}

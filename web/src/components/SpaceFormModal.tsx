import { useEffect, useId, useState, type FormEvent } from "react";
import { Button, Group, Input, Modal, Select, Stack, Textarea, TextInput } from "@mantine/core";
import { IconPhoto } from "@tabler/icons-react";
import { api, type SpaceDto } from "../api";
import { COVER_LABELS, coverClass, isCoverKey } from "../covers";
import { notifyError, notifySuccess } from "../notify";
import { CoverPicker } from "./page/CoverPicker";
import { DEFAULT_SPACE_ICON, SpaceIcon, spaceIconSelectData, spaceIconSelectValue } from "./SpaceIcon";
import { SpaceCover } from "./SpaceCover";

interface SpaceFormModalProps {
    opened: boolean;
    onClose: () => void;
    /** Present when editing an existing space; absent when creating. */
    space?: SpaceDto;
    onSaved: (space: SpaceDto) => void;
}

const KEY_PATTERN = /^[A-Z][A-Z0-9_-]{1,15}$/;

export function SpaceFormModal({ opened, onClose, space, onSaved }: SpaceFormModalProps) {
    const isEdit = space !== undefined;
    const [key, setKey] = useState("");
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [icon, setIcon] = useState<string>(DEFAULT_SPACE_ICON);
    const [cover, setCover] = useState<string>("");
    const [coverOpen, setCoverOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    // The cover label and the button's text name the picker button, so a screen reader announces both.
    const coverLabelId = useId();
    const coverTextId = useId();

    useEffect(() => {
        if (!opened) return;
        setKey(space?.key ?? "");
        setName(space?.name ?? "");
        setDescription(space?.description ?? "");
        setIcon(space?.icon ?? DEFAULT_SPACE_ICON);
        setCover(space?.cover ?? "");
    }, [opened, space]);

    const keyInvalid = !isEdit && key.length > 0 && !KEY_PATTERN.test(key);
    const canSubmit = name.trim().length > 0 && (isEdit || KEY_PATTERN.test(key)) && !busy;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        try {
            const cleanIcon = icon || DEFAULT_SPACE_ICON;
            const saved = space
                ? await api.updateSpace(space.id, {
                      name: name.trim(),
                      description: description.trim(),
                      icon: cleanIcon,
                      cover,
                  })
                : await api.createSpace({
                      key,
                      name: name.trim(),
                      description: description.trim(),
                      icon: cleanIcon,
                  });
            notifySuccess(isEdit ? "Простір оновлено" : `Простір «${saved.name}» створено`);
            onSaved(saved);
            onClose();
        } catch (error) {
            notifyError(error, isEdit ? "Не вдалося оновити простір" : "Не вдалося створити простір");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title={isEdit ? "Редагування простору" : "Новий простір"} centered>
            <form onSubmit={submit}>
                <Stack gap="md">
                    {!isEdit && (
                        <TextInput
                            label="Ключ"
                            description="Латиниця, цифри, «-» або «_». Використовується в адресі простору."
                            placeholder="ENG"
                            value={key}
                            onChange={(event) => setKey(event.currentTarget.value.toUpperCase())}
                            error={keyInvalid ? "Починається з літери; 2–16 символів: A–Z, 0–9, «-», «_»" : undefined}
                            required
                            maxLength={16}
                            data-autofocus
                        />
                    )}
                    <TextInput
                        label="Назва"
                        value={name}
                        onChange={(event) => setName(event.currentTarget.value)}
                        required
                        maxLength={120}
                        data-autofocus={isEdit || undefined}
                    />
                    <Textarea
                        label="Опис"
                        value={description}
                        onChange={(event) => setDescription(event.currentTarget.value)}
                        autosize
                        minRows={2}
                        maxRows={6}
                        maxLength={500}
                    />
                    <Group align="flex-end" gap="sm" wrap="nowrap">
                        <SpaceIcon value={icon} size={44} />
                        <Select
                            label="Іконка"
                            description="Видно в списках просторів і на головній"
                            data={spaceIconSelectData(icon)}
                            value={spaceIconSelectValue(icon)}
                            onChange={(value) => setIcon(value ?? DEFAULT_SPACE_ICON)}
                            allowDeselect={false}
                            checkIconPosition="right"
                            style={{ flex: 1, minWidth: 0 }}
                        />
                    </Group>
                    {/* A cover can be set on an existing space only: creating one stays as before. */}
                    {isEdit && (
                        <Input.Wrapper
                            label="Обкладинка"
                            labelProps={{ id: coverLabelId }}
                            description="Банер простору. Без обкладинки простір показує лише іконку."
                        >
                            <Stack gap="sm" mt={6}>
                                <SpaceCover cover={cover} />
                                <Group gap="sm">
                                    <CoverPicker opened={coverOpen} onOpenChange={setCoverOpen} value={cover} onPick={setCover}>
                                        <Button
                                            aria-labelledby={`${coverLabelId} ${coverTextId}`}
                                            variant="default"
                                            size="sm"
                                            leftSection={
                                                isCoverKey(cover) ? <span className={`cover-swatch ${coverClass(cover)}`} aria-hidden /> : <IconPhoto size={16} stroke={1.6} aria-hidden />
                                            }
                                        >
                                            <span id={coverTextId}>{isCoverKey(cover) ? COVER_LABELS[cover] : "Додати обкладинку"}</span>
                                        </Button>
                                    </CoverPicker>
                                </Group>
                            </Stack>
                        </Input.Wrapper>
                    )}
                    <Group justify="flex-end">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button type="submit" loading={busy} disabled={!canSubmit}>
                            {isEdit ? "Зберегти" : "Створити"}
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

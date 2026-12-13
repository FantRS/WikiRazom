import { useEffect, useState } from "react";
import { Button, Group, Modal, Select, Stack, Text } from "@mantine/core";
import type { DiagramDto } from "../api";
import { ErrorAlert, EmptyState, LoadingLines } from "./Common";

interface DiagramPickerModalProps {
    opened: boolean;
    onClose: () => void;
    diagrams: DiagramDto[] | undefined;
    loading: boolean;
    error: unknown;
    busy: boolean;
    onPick: (diagram: DiagramDto) => void;
}

/** Chooses one diagram of the space to link from the page. */
export function DiagramPickerModal({ opened, onClose, diagrams, loading, error, busy, onPick }: DiagramPickerModalProps) {
    const [selected, setSelected] = useState<string | null>(null);

    useEffect(() => {
        if (!opened) setSelected(null);
    }, [opened]);

    const list = diagrams ?? [];
    const chosen = list.find((diagram) => diagram.id === selected) ?? null;

    let body;
    if (error !== undefined && diagrams === undefined) {
        body = <ErrorAlert error={error} title="Не вдалося завантажити схеми" />;
    } else if (loading && diagrams === undefined) {
        body = <LoadingLines rows={2} />;
    } else if (list.length === 0) {
        body = (
            <EmptyState
                title="Схем ще немає"
                description="Створіть схему в розділі «Схеми» простору, а потім вставте її в сторінку."
            />
        );
    } else {
        body = (
            <Stack gap="md">
                <Select
                    label="Схема"
                    placeholder="Оберіть схему"
                    data={list.map((diagram) => ({ value: diagram.id, label: diagram.name }))}
                    value={selected}
                    onChange={setSelected}
                    searchable
                    nothingFoundMessage="Нічого не знайдено"
                    data-autofocus
                />
                {chosen && (
                    <Text size="sm" c="var(--app-text-muted)">
                        У сторінку буде додано посилання «Схема: {chosen.name}». Його можна відкрити в режимі перегляду
                        як картку схеми.
                    </Text>
                )}
                <Group justify="flex-end">
                    <Button variant="default" onClick={onClose} disabled={busy}>
                        Скасувати
                    </Button>
                    <Button disabled={!chosen} loading={busy} onClick={() => chosen && onPick(chosen)}>
                        Вставити
                    </Button>
                </Group>
            </Stack>
        );
    }

    return (
        <Modal opened={opened} onClose={onClose} title="Вставити схему" centered>
            {body}
        </Modal>
    );
}

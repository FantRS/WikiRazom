import { useEffect, useState, type FormEvent } from "react";
import { Button, Group, Modal, Stack, Textarea, TextInput } from "@mantine/core";
import { api, type DiagramDto } from "../api";
import { absoluteUrl } from "../diagrams";
import { notifyError, notifySuccess } from "../notify";

interface CreateDiagramModalProps {
    opened: boolean;
    onClose: () => void;
    spaceId: string;
    onCreated: (diagram: DiagramDto) => void;
}

const TEXT_PLACEHOLDER = "flowchart TD\n  A[Старт] --> B[Крок]";

/** Name, description and optional starting text; the new diagram opens in the studio in a new tab. */
export function CreateDiagramModal({ opened, onClose, spaceId, onCreated }: CreateDiagramModalProps) {
    const [name, setName] = useState("");
    const [desc, setDesc] = useState("");
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!opened) {
            setName("");
            setDesc("");
            setText("");
        }
    }, [opened]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (!trimmed || busy) return;
        // Opened inside the click so the browser does not block the tab; the address is set once the diagram exists.
        const tab = window.open("about:blank", "_blank");
        setBusy(true);
        try {
            const diagram = await api.createDiagram(spaceId, {
                name: trimmed,
                desc: desc.trim() || undefined,
                text: text.trim() ? text : undefined,
            });
            if (tab) tab.location.href = absoluteUrl(diagram.url);
            onCreated(diagram);
            onClose();
            notifySuccess(`Схему «${diagram.name}» створено`, "Готово");
        } catch (error) {
            tab?.close();
            notifyError(error, "Не вдалося створити схему");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Нова схема" centered size="lg">
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label="Назва"
                        placeholder="Наприклад, Погодження відпустки"
                        value={name}
                        onChange={(event) => setName(event.currentTarget.value)}
                        data-autofocus
                        required
                        maxLength={120}
                    />
                    <TextInput
                        label="Опис"
                        placeholder="Необов'язково: для чого ця схема"
                        value={desc}
                        onChange={(event) => setDesc(event.currentTarget.value)}
                        maxLength={2000}
                    />
                    <Textarea
                        label="Почати з Mermaid або тексту"
                        description="Необов'язково. Порожньо — відкриється порожня схема."
                        placeholder={TEXT_PLACEHOLDER}
                        value={text}
                        onChange={(event) => setText(event.currentTarget.value)}
                        autosize
                        minRows={4}
                        maxRows={12}
                        maxLength={200_000}
                        styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)" } }}
                    />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button type="submit" loading={busy} disabled={!name.trim()}>
                            Створити й відкрити
                        </Button>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

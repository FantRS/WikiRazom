import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Group, Modal, Stack, TextInput } from "@mantine/core";
import { api } from "../api";
import { GoogleImportButton } from "../google/GoogleImportAction";
import { notifyError } from "../notify";
import { useSpaceContext } from "./SpaceContext";

interface CreatePageModalProps {
    opened: boolean;
    onClose: () => void;
    spaceId: string;
    parentId: string | null;
}

/** Asks for a title, creates the page and opens it straight in the editor. */
export function CreatePageModal({ opened, onClose, spaceId, parentId }: CreatePageModalProps) {
    const navigate = useNavigate();
    const { bumpTree } = useSpaceContext();
    const [title, setTitle] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!opened) setTitle("");
    }, [opened]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = title.trim();
        if (!trimmed || busy) return;
        setBusy(true);
        try {
            const page = await api.createPage({ spaceId, parentId, title: trimmed });
            bumpTree();
            onClose();
            navigate(`/p/${page.id}?edit=1`);
        } catch (error) {
            notifyError(error, "Не вдалося створити сторінку");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal opened={opened} onClose={onClose} title={parentId ? "Нова підсторінка" : "Нова сторінка"} centered>
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label="Назва"
                        placeholder="Наприклад, Онбординг нового співробітника"
                        value={title}
                        onChange={(event) => setTitle(event.currentTarget.value)}
                        data-autofocus
                        required
                        maxLength={300}
                    />
                    <Group justify="space-between" gap="sm">
                        <GoogleImportButton request={{ kind: "doc-page", spaceId, parentId }} label="Імпортувати з Google Drive" onBeforeStart={onClose} />
                        <Group justify="flex-end" ml="auto">
                            <Button variant="default" onClick={onClose} disabled={busy}>
                                Скасувати
                            </Button>
                            <Button type="submit" loading={busy} disabled={!title.trim()}>
                                Створити
                            </Button>
                        </Group>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

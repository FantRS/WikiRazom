import { useEffect, useState } from "react";
import { Button, Group, Modal, Stack, TextInput } from "@mantine/core";
import { IconPlus, IconSchema, IconSearch } from "@tabler/icons-react";
import { CreateDiagramModal } from "./CreateDiagramModal";
import { useSpaceContext } from "./SpaceContext";
import { atLeast } from "../levels";
import type { DiagramDto } from "../api";
import { ErrorAlert, EmptyState, LoadingLines } from "./Common";

interface DiagramPickerModalProps {
    opened: boolean;
    spaceId?: string;
    onClose: () => void;
    diagrams: DiagramDto[] | undefined;
    loading: boolean;
    error: unknown;
    busy: boolean;
    onPick: (diagram: DiagramDto) => void;
}

/** Chooses one diagram of the space to link from the page. */
export function DiagramPickerModal({ opened, onClose, diagrams, loading, error, busy, onPick, spaceId }: DiagramPickerModalProps) {
    const { space, bumpDiagrams } = useSpaceContext();
    const [query, setQuery] = useState("");
    const [creating, setCreating] = useState(false);
    useEffect(() => {
        if (!opened) { setQuery(""); setCreating(false); }
    }, [opened]);
    const list = diagrams ?? [];
    const matches = list.filter(d => d.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    const canCreate = space && space.id === spaceId && atLeast(space.level, "edit") && !error;
    if (creating && opened && canCreate) {
        return <CreateDiagramModal opened insert spaceId={space.id} onClose={() => setCreating(false)}
            onCreated={diagram => { bumpDiagrams(); onPick(diagram); }} />;
    }
    return (
        <Modal opened={opened} onClose={onClose} title="Вставити схему" centered>
            <Stack gap="sm">
                {error && !diagrams ? <ErrorAlert error={error} title="Не вдалося завантажити схеми" /> :
                    loading && !diagrams ? <LoadingLines rows={2} /> : list.length === 0 ?
                    <EmptyState title="Схем ще немає" description={canCreate ? "Створіть першу схему прямо тут." : "Попросіть редактора простору додати схему."} /> :
                    <>
                        {list.length > 5 && <TextInput aria-label="Знайти схему" placeholder="Знайти схему" leftSection={<IconSearch size={16} />}
                            value={query} onChange={e => setQuery(e.currentTarget.value)} data-autofocus />}
                        <div className="studio-choices">
                            {matches.map(d => <button key={d.id} type="button" disabled={busy} onClick={() => onPick(d)}>
                                <IconSchema size={18} /><span>{d.name}</span><strong>Вставити</strong>
                            </button>)}
                            {!matches.length && <p>Схем із такою назвою немає.</p>}
                        </div>
                    </>}
                <Group justify="space-between">
                    {canCreate && <Button variant="light" leftSection={<IconPlus size={16}/>} disabled={busy} onClick={() => setCreating(true)}>Нова схема</Button>}
                    <Button variant="default" onClick={onClose} disabled={busy}>Скасувати</Button>
                </Group>
            </Stack>
        </Modal>
    );
}

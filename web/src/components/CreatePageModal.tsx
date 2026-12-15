import { useText } from "../settings/SettingsProvider";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, FileButton, Textarea, Button, Group, Modal, Stack, TextInput } from "@mantine/core";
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
    const ui=useText();
    const navigate = useNavigate();
    const { bumpTree } = useSpaceContext();
    const [title, setTitle] = useState("");
    const [content,setContent]=useState("");
    const [reading,setReading]=useState(false);
    async function read(file:File|null){
        if(!file)return;
        setReading(true);
        try {
            const {importText}=await import("../documents");
            const result=await importText(file);
            setContent(result);
            setTitle(file.name.replace(/\.[^.]+$/,"").slice(0,300));
        } catch(e){notifyError(e,"Не вдалося прочитати документ");}
        finally{setReading(false);}
    }
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!opened) {setTitle("");setContent("");}
    }, [opened]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = title.trim();
        if (!trimmed || busy || reading) return;
        setBusy(true);
        try {
            const page = await api.createPage({ spaceId, parentId, title: trimmed, contentMd:content });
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
        <Modal opened={opened} onClose={reading||busy?()=>{}:onClose} title={parentId ? ui("Нова підсторінка","New subpage") : ui("Нова сторінка","New page")} centered>
            <form onSubmit={submit}>
                <Stack gap="md">
                    <TextInput
                        label={ui("Назва","Title")}
                        placeholder={ui("Наприклад, Онбординг нового співробітника","For example, Onboarding a new colleague")}
                        value={title}
                        onChange={(event) => setTitle(event.currentTarget.value)}
                        data-autofocus
                        required
                        maxLength={300}
                    />
                    <FileButton onChange={read} accept=".docx,.pdf,.md,.markdown,.txt" disabled={busy||reading}>
                        {props=><Button {...props} variant="light" loading={reading}>{ui("Імпорт з файлу · Word, PDF, MD, TXT","Import file · Word, PDF, MD, TXT")}</Button>}
                    </FileButton>
                    {content && <>
                        <Alert>{ui("Перевірте текст перед створенням. Зображення й точна верстка не переносяться. Оригінал можна додати у вкладення.","Review the text before creating a page. Images and exact layout are omitted. Attach the original separately.")}</Alert>
                        <Textarea label={ui("Вміст у Markdown","Markdown content")} minRows={4} maxRows={9} autosize value={content} onChange={e=>setContent(e.currentTarget.value)}/>
                        <Button variant="subtle" onClick={()=>setContent("")}>{ui("Очистити імпорт","Clear import")}</Button>
                    </>}
                    <Group justify="space-between" gap="sm">
                        <GoogleImportButton request={{ kind: "doc-page", spaceId, parentId }} label={ui("Імпортувати з Google Drive","Import from Google Drive")} onBeforeStart={onClose} />
                        <Group justify="flex-end" ml="auto">
                            <Button variant="default" onClick={onClose} disabled={busy||reading}>
                                {ui("Скасувати","Cancel")}</Button>
                            <Button type="submit" loading={busy} disabled={!title.trim()||reading}>
                                {ui("Створити","Create")}</Button>
                        </Group>
                    </Group>
                </Stack>
            </form>
        </Modal>
    );
}

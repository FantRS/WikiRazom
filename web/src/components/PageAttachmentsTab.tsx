import { useState, type ReactNode } from "react";
import { ActionIcon, Button, FileButton, Group, Stack, Text, Tooltip } from "@mantine/core";
import {
    IconDownload,
    IconFile,
    IconFileSpreadsheet,
    IconFileText,
    IconFileTypeDoc,
    IconFileTypePdf,
    IconFileZip,
    IconMusic,
    IconPaperclip,
    IconPhoto,
    IconTrash,
    IconUpload,
    IconVideo,
} from "@tabler/icons-react";
import { api, type AttachmentDto } from "../api";
import { formatDate, formatFileSize, formatRelative } from "../format";
import { useAsync } from "../hooks";
import { notifyError, notifySuccess } from "../notify";
import { ActorName } from "./Badges";
import { ConfirmModal, EmptyState, ErrorAlert, ListRow, LoadingLines, Surface } from "./Common";

interface PageAttachmentsTabProps {
    /** Null while the page is not saved yet: uploads are disabled with a hint. */
    pageId: string | null;
    /** Users with edit level can upload and delete; others only download. */
    canEdit: boolean;
}

/** Tabler icon that matches the file type, judged by MIME type and then by extension. */
function fileIconFor(file: Pick<AttachmentDto, "mimeType" | "fileName">): ReactNode {
    const mime = file.mimeType.toLowerCase();
    const name = file.fileName.toLowerCase();
    const size = 18;
    if (mime.startsWith("image/")) return <IconPhoto size={size} stroke={1.6} />;
    if (mime.startsWith("video/")) return <IconVideo size={size} stroke={1.6} />;
    if (mime.startsWith("audio/")) return <IconMusic size={size} stroke={1.6} />;
    if (mime === "application/pdf" || name.endsWith(".pdf")) return <IconFileTypePdf size={size} stroke={1.6} />;
    if (/\.(xlsx?|csv|tsv|ods)$/.test(name) || mime.includes("spreadsheet") || mime === "text/csv") {
        return <IconFileSpreadsheet size={size} stroke={1.6} />;
    }
    if (/\.(docx?|odt|rtf)$/.test(name) || mime.includes("wordprocessing") || mime === "application/msword") {
        return <IconFileTypeDoc size={size} stroke={1.6} />;
    }
    if (/\.(zip|rar|7z|tar|gz)$/.test(name) || mime.includes("zip") || mime.includes("compressed")) {
        return <IconFileZip size={size} stroke={1.6} />;
    }
    if (mime.startsWith("text/") || /\.(md|txt)$/.test(name)) return <IconFileText size={size} stroke={1.6} />;
    return <IconFile size={size} stroke={1.6} />;
}

export function PageAttachmentsTab({ pageId, canEdit }: PageAttachmentsTabProps) {
    const files = useAsync(pageId ? () => api.listAttachments(pageId) : null, [pageId]);
    const [uploading, setUploading] = useState(false);
    const [target, setTarget] = useState<AttachmentDto | null>(null);
    const [deleting, setDeleting] = useState(false);

    const upload = async (file: File | null) => {
        if (!file || !pageId || uploading) return;
        setUploading(true);
        try {
            const dto = await api.uploadAttachment(pageId, file);
            notifySuccess(`Файл «${dto.fileName}» додано`, "Завантажено");
            files.reload();
        } catch (error) {
            notifyError(error, "Не вдалося завантажити файл");
        } finally {
            setUploading(false);
        }
    };

    const remove = async () => {
        if (!target || deleting) return;
        setDeleting(true);
        try {
            await api.deleteAttachment(target.id);
            setTarget(null);
            notifySuccess("Вкладення видалено", "Видалено");
            files.reload();
        } catch (error) {
            notifyError(error, "Не вдалося видалити вкладення");
        } finally {
            setDeleting(false);
        }
    };

    let content: ReactNode;
    const list = files.data ?? [];
    if (files.error !== undefined && files.data === undefined) {
        content = <ErrorAlert error={files.error} title="Не вдалося завантажити вкладення" />;
    } else if (pageId && files.loading && files.data === undefined) {
        content = <LoadingLines rows={3} />;
    } else if (list.length === 0) {
        content = <EmptyState bordered title="Вкладень ще немає" icon={<IconPaperclip size={24} stroke={1.7} />} />;
    } else {
        content = (
            <Surface flush>
                {list.map((file) => (
                    <ListRow key={file.id}>
                        <span className="attachment-icon" aria-hidden>
                            {fileIconFor(file)}
                        </span>
                        <div className="attachment-main">
                            <a
                                className="attachment-name"
                                href={file.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={file.fileName}
                            >
                                {file.fileName}
                            </a>
                            <div className="attachment-meta">
                                <span>{formatFileSize(file.sizeBytes)}</span>
                                <span className="meta-dot">
                                    <ActorName actor={file.uploadedBy} size="xs" />
                                </span>
                                <span className="meta-dot" title={formatDate(file.createdAt)}>
                                    {formatRelative(file.createdAt)}
                                </span>
                            </div>
                        </div>
                        <div className="attachment-actions">
                            <Tooltip label="Завантажити" withArrow>
                                <ActionIcon
                                    variant="subtle"
                                    color="gray"
                                    component="a"
                                    href={file.url}
                                    download={file.fileName}
                                    aria-label={`Завантажити ${file.fileName}`}
                                >
                                    <IconDownload size={16} />
                                </ActionIcon>
                            </Tooltip>
                            {canEdit && (
                                <Tooltip label="Видалити" withArrow>
                                    <ActionIcon
                                        variant="subtle"
                                        color="red"
                                        aria-label={`Видалити ${file.fileName}`}
                                        onClick={() => setTarget(file)}
                                    >
                                        <IconTrash size={16} />
                                    </ActionIcon>
                                </Tooltip>
                            )}
                        </div>
                    </ListRow>
                ))}
            </Surface>
        );
    }

    return (
        <Stack gap="md">
            {canEdit && (
                <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                    <Text size="sm" c="var(--app-text-muted)">
                        {pageId
                            ? "Зображення можна також перетягнути або вставити прямо в текст сторінки."
                            : "Спочатку збережіть сторінку, щоб додавати вкладення."}
                    </Text>
                    <FileButton onChange={(file) => void upload(file)} disabled={!pageId || uploading}>
                        {(props) => (
                            <Button {...props} variant="default" size="sm" leftSection={<IconUpload size={16} />} loading={uploading}>
                                Завантажити файл
                            </Button>
                        )}
                    </FileButton>
                </Group>
            )}

            {content}

            <ConfirmModal
                opened={target !== null}
                title="Видалити вкладення?"
                message={`Файл «${target?.fileName ?? ""}» буде видалено. Зображення в тексті сторінки перестануть відображатися.`}
                confirmLabel="Видалити"
                loading={deleting}
                onConfirm={() => void remove()}
                onClose={() => setTarget(null)}
            />
        </Stack>
    );
}

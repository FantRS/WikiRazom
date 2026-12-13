import type { ReactNode } from "react";
import { Badge, Button, Modal } from "@mantine/core";
import { IconShieldCheck } from "@tabler/icons-react";
import type { PageDto } from "../../api";
import { formatDate, formatDateTime, formatRelative, pluralUk } from "../../format";
import { LEVEL_LABELS } from "../../levels";
import { ActorName, FreshnessBadge, StatusBadge } from "../Badges";

interface PageInfoModalProps {
    opened: boolean;
    onClose: () => void;
    page: PageDto;
    /** The verify action shows only for users who may edit a page with a review interval. */
    canVerify: boolean;
    verifying: boolean;
    onVerify: () => void;
}

/** "Про сторінку" from the page menu: owner, dates, status, the reader's level, version, tags and the review schedule. */
export function PageInfoModal({ opened, onClose, page, canVerify, verifying, onVerify }: PageInfoModalProps) {
    const interval = page.reviewIntervalDays;
    return (
        <Modal opened={opened} onClose={onClose} title="Про сторінку" size={360} centered>
            <div className="page-info-body">
                <dl className="page-info-list">
                    <InfoRow label="Власник">
                        <ActorName actor={page.owner} size="sm" />
                    </InfoRow>
                    <InfoRow label="Оновлено">
                        <span>{formatDateTime(page.updatedAt)}</span>
                        <span className="page-info-muted">{formatRelative(page.updatedAt)}</span>
                    </InfoRow>
                    <InfoRow label="Статус">
                        <StatusBadge status={page.status} />
                    </InfoRow>
                    <InfoRow label="Ваш рівень">{LEVEL_LABELS[page.level]}</InfoRow>
                    <InfoRow label="Версія">{page.version}</InfoRow>
                    {page.tags.length > 0 && (
                        <InfoRow label="Теги">
                            <span className="page-info-tags">
                                {page.tags.map((tag) => (
                                    <Badge key={tag} size="sm" variant="light" color="gray">
                                        {tag}
                                    </Badge>
                                ))}
                            </span>
                        </InfoRow>
                    )}
                    {interval !== null && (
                        <InfoRow label="Перевірка">
                            <span>
                                кожні {interval} {pluralUk(interval, "день", "дні", "днів")}
                            </span>
                            <FreshnessBadge page={page} />
                        </InfoRow>
                    )}
                    {interval !== null && page.reviewDueAt && (
                        <InfoRow label="Наступна">{formatDate(page.reviewDueAt)}</InfoRow>
                    )}
                </dl>
                {canVerify && (
                    <Button
                        variant="default"
                        size="xs"
                        fullWidth
                        leftSection={<IconShieldCheck size={14} />}
                        loading={verifying}
                        onClick={onVerify}
                    >
                        Позначити перевіреною
                    </Button>
                )}
            </div>
        </Modal>
    );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="page-info-row">
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}

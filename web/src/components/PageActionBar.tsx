import { Fragment, useState, type ReactNode } from "react";
import { ActionIcon, Button, Menu, Popover, Tooltip } from "@mantine/core";
import { useDisclosure, useMediaQuery } from "@mantine/hooks";
import {
    IconArrowsMaximize,
    IconArrowsMove,
    IconDots,
    IconDownload,
    IconGitPullRequest,
    IconHistory,
    IconInfoCircle,
    IconKey,
    IconLink,
    IconMessage,
    IconPaperclip,
    IconPencil,
    IconPlus,
    IconPrinter,
    IconSchema,
    IconSettings,
    IconSparkles,
    IconTextSize,
    IconTrash,
} from "@tabler/icons-react";
import type { PageDto } from "../api";
import { FavoriteButton } from "./FavoriteButton";
import { PinPageAction } from "./space/PinPageAction";
import { FontSizeControl } from "./page/FontSizeControl";
import { PageInfoModal } from "./page/PageInfo";

/** Tabs under the article that the top bar can open. Comments live in the rail or the drawer, not in a tab. */
export type PageTabValue = "attachments" | "history";

interface PageActionBarProps {
    pageId: string;
    page: PageDto;
    canEdit: boolean;
    canPropose: boolean;
    isPageAdmin: boolean;
    hasReviewInterval: boolean;
    verifying: boolean;
    /** Open comments of the page; shown as a count in the "Ще" menu. */
    commentsCount?: number;
    onOpenTab: (tab: PageTabValue) => void;
    /** Rail composer on wide screens, drawer below 1200px. */
    onOpenComments: () => void;
    /** Toggles focus mode (the "f" shortcut); the item is hidden below 768px, where focus mode is off. */
    onFocusMode: () => void;
    onCopyLink: () => void;
    onEdit: () => void;
    onPropose: () => void;
    onVerify: () => void;
    onCreateChild: () => void;
    onMove: () => void;
    onInsertDiagram: () => void;
    onSettings: () => void;
    onExport: () => void;
    onPermissions: () => void;
    onDelete: () => void;
    /** Opens WikiRazom AI for this page; the button is hidden when AI is off. */
    onAi?: () => void;
}

/** Below this width the copy-link icon moves into the "Ще" menu too. */
const COMPACT_QUERY = "(max-width: 640px)";

/**
 * Right side of the page top bar: primary action | star, AI and copy link | "Ще" menu.
 * Controls are 32px tall and 1px dividers separate the groups. Less used things (page info, history, comments,
 * attachments) live in the menu, so the row stays calm on every width.
 */
export function PageActionBar(props: PageActionBarProps) {
    const { pageId, page, canEdit, canPropose, isPageAdmin, hasReviewInterval, verifying, commentsCount } = props;
    const compact = useMediaQuery(COMPACT_QUERY) ?? false;
    // Focus mode is for wide screens only (the sidebar and the rail are the chrome it hides).
    const wide = useMediaQuery("(min-width: 768px)") ?? false;
    const [infoOpened, infoHandlers] = useDisclosure(false);
    const [sizeOpened, setSizeOpened] = useState(false);

    const primaryButton = canEdit ? (
        <Button size="sm" leftSection={<IconPencil size={16} />} onClick={props.onEdit}>
            Редагувати
        </Button>
    ) : canPropose ? (
        <Button size="sm" leftSection={<IconGitPullRequest size={16} />} onClick={props.onPropose}>
            Запропонувати зміну
        </Button>
    ) : null;

    const groups: ReactNode[] = [];
    if (primaryButton) {
        groups.push(<div className="page-actions-group">{primaryButton}</div>);
    }
    groups.push(
        <div className="page-actions-group">
            {!compact && (
                <Popover width={224} position="bottom-end" withArrow shadow="md" trapFocus returnFocus>
                    <Popover.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label="Вигляд тексту" title="Вигляд тексту">
                            <IconTextSize size={19} stroke={1.7} />
                        </ActionIcon>
                    </Popover.Target>
                    <Popover.Dropdown>
                        <strong className="reading-label">Розмір тексту</strong>
                        <FontSizeControl />
                        {wide && <Button fullWidth variant="light" size="xs" mt="xs" leftSection={<IconArrowsMaximize size={15} />} onClick={props.onFocusMode}>
                            Режим фокусу · F
                        </Button>}
                    </Popover.Dropdown>
                </Popover>
            )}
            <FavoriteButton pageId={pageId} size="md" />
            {props.onAi && (
                <Button
                    size="sm"
                    variant="default"
                    className="page-ai-button"
                    leftSection={
                        <span className="page-ai-tile" aria-hidden>
                            <IconSparkles size={11} stroke={2} />
                        </span>
                    }
                    onClick={props.onAi}
                >
                    AI
                </Button>
            )}
            {!compact && <IconAction label="Копіювати посилання" icon={<IconLink size={18} stroke={1.6} />} onClick={props.onCopyLink} />}
        </div>,
    );
    groups.push(
        <Menu key="menu" position="bottom-end" width={248} shadow="md">
            <Menu.Target>
                <ActionIcon size={32} aria-label="Ще дії сторінки">
                    <IconDots size={18} />
                </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
                <Menu.Item leftSection={<IconInfoCircle size={16} />} onClick={infoHandlers.open}>
                    Про сторінку
                </Menu.Item>
                <Menu.Item leftSection={<IconHistory size={16} />} onClick={() => props.onOpenTab("history")}>
                    Історія версій
                </Menu.Item>
                <Menu.Item
                    leftSection={<IconMessage size={16} />}
                    rightSection={commentsCount ? <span className="page-menu-count">{commentsCount}</span> : null}
                    onClick={props.onOpenComments}
                >
                    Коментарі
                </Menu.Item>
                <Menu.Item leftSection={<IconPaperclip size={16} />} onClick={() => props.onOpenTab("attachments")}>
                    Вкладення
                </Menu.Item>
                {wide && (
                    <Menu.Item leftSection={<IconArrowsMaximize size={16} />} rightSection={<kbd className="kbd-hint">F</kbd>} onClick={props.onFocusMode}>
                        Режим фокусу
                    </Menu.Item>
                )}
                <Menu.Item leftSection={<IconPrinter size={16} />} onClick={() => window.print()}>
                    Друкувати або зберегти PDF
                </Menu.Item>
                {compact && (
                    <Menu.Item leftSection={<IconLink size={16} />} onClick={props.onCopyLink}>
                        Копіювати посилання
                    </Menu.Item>
                )}
                {compact && (
                    // Stays open so the size steps can be tried in place; the control sits right under the item.
                    <Menu.Item
                        leftSection={<IconTextSize size={16} />}
                        aria-expanded={sizeOpened}
                        closeMenuOnClick={false}
                        onClick={() => setSizeOpened((opened) => !opened)}
                    >
                        Розмір тексту
                    </Menu.Item>
                )}
                {compact && sizeOpened && <FontSizeControl />}
                <Menu.Divider />
                {canEdit && (
                    <Menu.Item leftSection={<IconPlus size={16} />} onClick={props.onCreateChild}>
                        Нова підсторінка
                    </Menu.Item>
                )}
                {canEdit && (
                    <Menu.Item leftSection={<IconArrowsMove size={16} />} onClick={props.onMove}>
                        Перемістити
                    </Menu.Item>
                )}
                {canEdit && (
                    <Menu.Item leftSection={<IconSchema size={16} />} onClick={props.onInsertDiagram}>
                        Вставити схему
                    </Menu.Item>
                )}
                {canEdit && (
                    <Menu.Item leftSection={<IconSettings size={16} />} onClick={props.onSettings}>
                        Налаштування
                    </Menu.Item>
                )}
                <PinPageAction pageId={pageId} spaceId={page.spaceId} />
                <Menu.Item leftSection={<IconDownload size={16} />} onClick={props.onExport}>
                    Експорт у Markdown (.md)
                </Menu.Item>
                {isPageAdmin && (
                    <Menu.Item leftSection={<IconKey size={16} />} onClick={props.onPermissions}>
                        Права
                    </Menu.Item>
                )}
                {isPageAdmin && <Menu.Divider />}
                {isPageAdmin && (
                    <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={props.onDelete}>
                        Видалити
                    </Menu.Item>
                )}
            </Menu.Dropdown>
        </Menu>,
    );

    return (
        <>
            <div className="page-actions">
                {groups.map((group, index) => (
                    <Fragment key={index}>
                        {index > 0 && <span className="page-actions-divider" aria-hidden />}
                        {group}
                    </Fragment>
                ))}
            </div>
            <PageInfoModal
                opened={infoOpened}
                onClose={infoHandlers.close}
                page={page}
                canVerify={canEdit && hasReviewInterval}
                verifying={verifying}
                onVerify={props.onVerify}
            />
        </>
    );
}

/** Icon-only shortcut with a tooltip. */
function IconAction({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
    return (
        <Tooltip label={label} withArrow>
            <ActionIcon size={32} variant="subtle" color="gray" className="page-action-icon" aria-label={label} onClick={onClick}>
                {icon}
            </ActionIcon>
        </Tooltip>
    );
}

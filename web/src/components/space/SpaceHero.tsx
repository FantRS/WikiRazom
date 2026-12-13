import { useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ActionIcon, Button, Menu, Tooltip } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconDots } from "@tabler/icons-react";
import type { SpaceDto } from "../../api";
import { isCoverKey } from "../../covers";
import { SpaceCover } from "../SpaceCover";
import { SpaceIcon } from "../SpaceIcon";
import { SpaceOwners } from "./SpaceOwners";

/** A secondary action of the space: an icon button on wide screens, an item of the "Ще" menu on phones. */
export interface SpaceHeroTool {
    key: string;
    label: string;
    Icon: ComponentType<{ size?: number; stroke?: number }>;
    onClick: () => void;
    loading?: boolean;
}

/** Below this width the secondary actions move into one menu. */
const COMPACT_QUERY = "(max-width: 640px)";

interface SpaceHeroProps {
    space: SpaceDto;
    /** Buttons that stay visible on every width: a new page, the Google import. */
    primaryActions?: ReactNode;
    tools: SpaceHeroTool[];
    /** The line under the description: the pages count and the viewer's level. */
    meta?: ReactNode;
}

/**
 * Header of the space: with a cover, a banner and the icon on its lower left edge; without one, the icon sits beside
 * the name and the header stays plain. Name, description (three lines, then "Показати більше"), the owners, and the
 * actions on the right.
 */
export function SpaceHero({ space, primaryActions, tools, meta }: SpaceHeroProps) {
    const hasCover = isCoverKey(space.cover);
    return (
        <header className={`space-hero${hasCover ? " has-cover" : ""}`}>
            {hasCover && (
                <div className="space-hero-cover">
                    <SpaceCover cover={space.cover} />
                    <div className="space-hero-icon">
                        <SpaceIcon value={space.icon} size={56} />
                    </div>
                </div>
            )}
            <div className="space-hero-main">
                <div className="space-hero-id">
                    {!hasCover && <SpaceIcon value={space.icon} size={48} />}
                    <div className="space-hero-text">
                        <div className="page-header-eyebrow" title={`Ключ простору: ${space.key}`}>
                            Простір
                        </div>
                        <h1 className="page-header-title">{space.name}</h1>
                        {space.description && <SpaceDescription text={space.description} />}
                        {meta}
                        <SpaceOwners owners={space.owners} />
                    </div>
                </div>
                <div className="space-hero-actions">
                    {primaryActions}
                    {tools.length > 0 && <HeroTools tools={tools} />}
                </div>
            </div>
        </header>
    );
}

/** The description clipped to three lines. A clipped one gets a toggle; a short one stays as it is. */
function SpaceDescription({ text }: { text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [clipped, setClipped] = useState(false);

    // Measured while collapsed only: an open text is not clipped, so its size says nothing about the clip. The box itself is
    // watched, not the window: a folded sidebar or a wrapped owners row narrows the text without any window resize.
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || open) return;
        const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [text, open]);

    return (
        <>
            <div ref={ref} className={`space-hero-description${open ? " is-open" : ""}`}>
                {text}
            </div>
            {(clipped || open) && (
                <Button variant="subtle" color="gray" size="xs" className="space-hero-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                    {open ? "Згорнути" : "Показати більше"}
                </Button>
            )}
        </>
    );
}

/** Secondary actions: icon buttons with tooltips, or one "Ще" menu on phones (a single action stays a button). */
function HeroTools({ tools }: { tools: SpaceHeroTool[] }) {
    const compact = useMediaQuery(COMPACT_QUERY) ?? false;
    if (compact && tools.length > 1) {
        return (
            <Menu position="bottom-end" width={248} shadow="md">
                <Menu.Target>
                    <ActionIcon variant="default" size="lg" aria-label="Ще дії простору">
                        <IconDots size={18} />
                    </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                    {tools.map(({ key, label, Icon, onClick }) => (
                        <Menu.Item key={key} leftSection={<Icon size={16} stroke={1.7} />} onClick={onClick}>
                            {label}
                        </Menu.Item>
                    ))}
                </Menu.Dropdown>
            </Menu>
        );
    }
    return (
        <>
            {tools.map(({ key, label, Icon, onClick, loading }) => (
                <Tooltip key={key} label={label}>
                    <ActionIcon variant="default" size="lg" aria-label={label} loading={loading} onClick={onClick}>
                        <Icon size={18} stroke={1.7} />
                    </ActionIcon>
                </Tooltip>
            ))}
        </>
    );
}

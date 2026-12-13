import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ActionIcon, Menu } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconChevronDown, IconDots } from "@tabler/icons-react";
import { api, type TreeNode } from "../../api";
import { useAsync } from "../../hooks";
import { LoadingLines } from "../Common";
import { SPACE_ICON_OPTIONS, SpaceIcon } from "../SpaceIcon";
import { collapseTrail, siblingPages } from "./breadcrumbsModel";

export interface BreadcrumbSpace {
    key: string;
    name: string;
    /** Icon key of the space; null while only the cached tree is known. */
    icon: string | null;
}

export interface BreadcrumbAncestor {
    id: string;
    title: string;
}

export interface BreadcrumbsProps {
    /** The space of the page; null while nothing is known yet. */
    space: BreadcrumbSpace | null;
    /** Ancestors of the page, root first. */
    ancestors: readonly BreadcrumbAncestor[];
    /** Title of the current page; null while it loads, and then the current crumb is left out. */
    title: string | null;
    /** The sidebar's tree of this space. Siblings come from it, so the menus make no request. Null until it has loaded. */
    nodes: readonly TreeNode[] | null;
}

/** A crumb before the current page: the space, or one of the ancestors. */
type Crumb =
    | { kind: "space"; key: string; label: string; icon: ReactNode }
    | { kind: "page"; id: string; label: string; parentId: string | null };

interface MenuEntry {
    key: string;
    label: string;
    to: string;
    current?: boolean;
}

/**
 * Menu of a crumb: a chevron (same-level siblings) or "…" (the hidden part of a long path). Entries are links. The
 * menu is positioned in a portal, so the narrow top bar never clips it.
 */
function CrumbMenu({
    label,
    trigger,
    entries,
    footer,
    onOpen,
    failed = false,
    emptyText = "Немає інших сторінок",
    errorText = "Не вдалося завантажити сторінки",
}: {
    label: string;
    trigger: "chevron" | "more";
    /** Null while the entries load. */
    entries: MenuEntry[] | null;
    footer?: MenuEntry;
    onOpen?: () => void;
    /** The entries could not load: the menu says so instead of looking empty. */
    failed?: boolean;
    /** Shown when the list has no entries. */
    emptyText?: string;
    errorText?: string;
}) {
    return (
        <Menu position="bottom-start" width={260} shadow="md" withinPortal onOpen={onOpen}>
            <Menu.Target>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label={label} className="crumb-menu-trigger">
                    {trigger === "more" ? <IconDots size={14} /> : <IconChevronDown size={14} />}
                </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
                {failed ? (
                    <Menu.Label>{errorText}</Menu.Label>
                ) : entries === null ? (
                    <div className="crumb-menu-loading">
                        <LoadingLines rows={3} />
                    </div>
                ) : entries.length === 0 ? (
                    <Menu.Label>{emptyText}</Menu.Label>
                ) : (
                    entries.map((entry) => (
                        <Menu.Item
                            key={entry.key}
                            component={Link}
                            to={entry.to}
                            aria-current={entry.current ? "page" : undefined}
                            className={entry.current ? "is-current" : undefined}
                        >
                            {entry.label}
                        </Menu.Item>
                    ))
                )}
                {footer && (entries !== null || failed) && (
                    <>
                        <Menu.Divider />
                        <Menu.Item component={Link} to={footer.to}>
                            {footer.label}
                        </Menu.Item>
                    </>
                )}
            </Menu.Dropdown>
        </Menu>
    );
}

/** The space's menu lists the other spaces. They are loaded when the menu opens, not on every page view. */
function SpaceCrumbMenu({ spaceKey }: { spaceKey: string }) {
    const [wanted, setWanted] = useState(false);
    const spaces = useAsync(wanted ? () => api.listSpaces() : null, [wanted]);
    const entries: MenuEntry[] | null =
        spaces.data !== undefined
            ? spaces.data.filter((item) => item.key !== spaceKey).map((item) => ({ key: item.id, label: item.name, to: `/s/${item.key}` }))
            : null;
    return (
        <CrumbMenu
            label="Інші простори"
            trigger="chevron"
            entries={entries}
            failed={spaces.data === undefined && spaces.error !== undefined}
            emptyText="Немає інших просторів"
            errorText="Не вдалося завантажити простори"
            footer={{ key: "all", label: "Усі простори", to: "/" }}
            onOpen={() => setWanted(true)}
        />
    );
}

/** A page's menu lists the pages on its own level, the current one marked. */
function PageCrumbMenu({ crumb, nodes, spaceKey }: { crumb: Extract<Crumb, { kind: "page" }>; nodes: readonly TreeNode[] | null; spaceKey: string }) {
    const entries: MenuEntry[] | null =
        nodes === null
            ? null
            : siblingPages(nodes, crumb.parentId, crumb.id).map((node) => ({
                  key: node.id,
                  label: node.title || "Без назви",
                  to: `/p/${node.id}`,
                  current: node.id === crumb.id,
              }));
    return (
        <CrumbMenu
            label={`Сусідні сторінки: ${crumb.label}`}
            trigger="chevron"
            entries={entries}
            footer={{ key: "all", label: "Усі сторінки простору", to: `/s/${spaceKey}` }}
        />
    );
}

function crumbTo(crumb: Crumb): string {
    return crumb.kind === "space" ? `/s/${crumb.key}` : `/p/${crumb.id}`;
}

/**
 * The breadcrumbs of the page: "Простір › Батьківська › … › Поточна". Each crumb links to its page or space; a chevron
 * next to it lists the pages on the same level (for the space, the other spaces). On phones (up to 640 px) a long trail
 * shows only the nearest parent, and "…" lists the rest. The current page is not a link.
 */
export function Breadcrumbs({ space, ancestors, title, nodes }: BreadcrumbsProps) {
    const compact = useMediaQuery("(max-width: 640px)") ?? false;

    const trail: Crumb[] = [];
    if (space) {
        const iconKey = space.icon;
        trail.push({
            kind: "space",
            key: space.key,
            label: space.name,
            // Only the known icon set gets a tile: legacy text icons are too small at crumb size.
            icon:
                iconKey !== null && SPACE_ICON_OPTIONS.some((option) => option.key === iconKey) ? (
                    <span className="crumb-icon">
                        <SpaceIcon value={iconKey} size={18} />
                    </span>
                ) : null,
        });
    }
    ancestors.forEach((ancestor, index) => {
        trail.push({
            kind: "page",
            id: ancestor.id,
            label: ancestor.title || "Без назви",
            parentId: index === 0 ? null : ancestors[index - 1].id,
        });
    });

    const { hidden, shown } = collapseTrail(trail, compact);
    const spaceKey = space?.key ?? "";

    const renderCrumb = (crumb: Crumb) => (
        <Link to={crumbTo(crumb)} className="crumb-link" title={crumb.label}>
            {crumb.kind === "space" && crumb.icon}
            <span className="crumb-text">{crumb.label}</span>
        </Link>
    );

    return (
        <nav aria-label="Навігація шляхом" className="page-crumbs crumbs">
            <ol className="crumbs-list">
                {hidden.length > 0 && (
                    <>
                        <li className="crumbs-item">
                            <CrumbMenu
                                label="Приховані частини шляху"
                                trigger="more"
                                entries={hidden.map((crumb) => ({ key: crumbTo(crumb), label: crumb.label, to: crumbTo(crumb) }))}
                            />
                        </li>
                        <li className="crumbs-sep" aria-hidden>
                            ›
                        </li>
                    </>
                )}
                {shown.map((crumb, index) => (
                    <Fragment key={crumbTo(crumb)}>
                        <li className="crumbs-item">
                            {renderCrumb(crumb)}
                            {crumb.kind === "space" ? (
                                <SpaceCrumbMenu spaceKey={crumb.key} />
                            ) : (
                                <PageCrumbMenu crumb={crumb} nodes={nodes} spaceKey={spaceKey} />
                            )}
                        </li>
                        {/* No separator after the last crumb while the current title is not known yet: nothing follows it. */}
                        {(title !== null || index < shown.length - 1) && (
                            <li className="crumbs-sep" aria-hidden>
                                ›
                            </li>
                        )}
                    </Fragment>
                ))}
                {title !== null && (
                    <li className="crumbs-item crumbs-current">
                        <span className="crumb-text" aria-current="page">
                            {title || "Без назви"}
                        </span>
                    </li>
                )}
            </ol>
        </nav>
    );
}

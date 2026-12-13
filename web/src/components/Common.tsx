import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Alert, Button, Group, Modal, Skeleton, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconInbox } from "@tabler/icons-react";
import { describeError } from "../format";

interface ConfirmModalProps {
    opened: boolean;
    title: string;
    message: ReactNode;
    confirmLabel: string;
    color?: string;
    loading?: boolean;
    onConfirm: () => void;
    onClose: () => void;
}

export function ConfirmModal({ opened, title, message, confirmLabel, color = "red", loading, onConfirm, onClose }: ConfirmModalProps) {
    return (
        <Modal opened={opened} onClose={onClose} title={title} centered size="sm">
            <Stack gap="lg">
                <Text size="sm" c="var(--app-text-muted)">
                    {message}
                </Text>
                <Group justify="flex-end" gap="xs">
                    <Button variant="default" onClick={onClose} disabled={loading}>
                        Скасувати
                    </Button>
                    <Button color={color} onClick={onConfirm} loading={loading}>
                        {confirmLabel}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}

/** Page container: centred column with the app's content width and gutters. */
export function AppPage({ children, width = "default" }: { children: ReactNode; width?: "default" | "narrow" | "wide" }) {
    const mod = width === "narrow" ? " is-narrow" : width === "wide" ? " is-wide" : "";
    return <div className={`app-page${mod}`}>{children}</div>;
}

interface PageHeaderProps {
    title: ReactNode;
    /** Small line above the title: a section name or breadcrumbs. */
    eyebrow?: ReactNode;
    description?: ReactNode;
    /** Leading visual, e.g. a SpaceIcon. */
    icon?: ReactNode;
    actions?: ReactNode;
}

/** Top of every screen: eyebrow, title, description on the left, actions on the right. */
export function PageHeader({ title, eyebrow, description, icon, actions }: PageHeaderProps) {
    return (
        <header className="page-header">
            <Group gap="md" wrap="nowrap" align="flex-start" style={{ minWidth: 0, flex: 1 }}>
                {icon}
                <div style={{ minWidth: 0 }}>
                    {eyebrow && <div className="page-header-eyebrow">{eyebrow}</div>}
                    <h1 className="page-header-title">{title}</h1>
                    {description && <div className="page-header-description">{description}</div>}
                </div>
            </Group>
            {actions && (
                <Group gap="xs" wrap="wrap">
                    {actions}
                </Group>
            )}
        </header>
    );
}

interface SurfaceProps {
    title?: ReactNode;
    /** Right side of the header: a link, a button, a count. */
    action?: ReactNode;
    /** Body without padding, for lists of ListRow. */
    flush?: boolean;
    children: ReactNode;
    className?: string;
}

/** Bordered panel with an optional header. The basic building block of dashboards and settings. */
export function Surface({ title, action, flush, children, className }: SurfaceProps) {
    return (
        <section className={`surface${className ? ` ${className}` : ""}`}>
            {(title || action) && (
                <div className="surface-header">
                    <div className="surface-title">{title}</div>
                    {action}
                </div>
            )}
            <div className={`surface-body${flush ? " is-flush" : ""}`}>{children}</div>
        </section>
    );
}

/** One row inside a flush Surface; a link when `to` is given. */
export function ListRow({ to, onClick, children }: { to?: string; onClick?: () => void; children: ReactNode }) {
    if (to) {
        return (
            <Link to={to} className="list-row">
                {children}
            </Link>
        );
    }
    if (onClick) {
        return (
            <button type="button" className="list-row is-interactive" onClick={onClick} style={{ width: "100%", border: 0, background: "none", font: "inherit", textAlign: "left", cursor: "pointer" }}>
                {children}
            </button>
        );
    }
    return <div className="list-row">{children}</div>;
}

/** Key number for dashboards. Becomes a link when `to` is given. */
export function StatCard({ label, value, hint, icon, to }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon?: ReactNode; to?: string }) {
    const body = (
        <>
            <Group justify="space-between" wrap="nowrap" gap="xs">
                <span className="stat-label">{label}</span>
                {icon && <span style={{ color: "var(--app-text-faint)", display: "grid" }}>{icon}</span>}
            </Group>
            <div className="stat-value">{value}</div>
            {hint && <div className="stat-hint">{hint}</div>}
        </>
    );
    return to ? (
        <Link to={to} className="stat-card">
            {body}
        </Link>
    ) : (
        <div className="stat-card">{body}</div>
    );
}

interface EmptyStateProps {
    title: string;
    description?: ReactNode;
    action?: ReactNode;
    icon?: ReactNode;
    /** Illustration in place of the icon tile. Compact spots pass a small size (88-96) and sit in `.ill-compact`. */
    illustration?: ReactNode;
    /** Dashed outline, for an empty area that stands on its own on the page. */
    bordered?: boolean;
}

export function EmptyState({ title, description, action, icon, illustration, bordered }: EmptyStateProps) {
    const hasArt = Boolean(illustration);
    const classes = ["empty-state", bordered && "is-bordered", hasArt && "has-illustration"].filter(Boolean).join(" ");
    return (
        <div className={classes}>
            {hasArt ? (
                <div className="empty-state-art" aria-hidden>
                    {illustration}
                </div>
            ) : (
                <div className="empty-state-icon" aria-hidden>
                    {icon ?? <IconInbox size={24} stroke={1.7} />}
                </div>
            )}
            <Text fw={650} size="md">
                {title}
            </Text>
            {description && (
                <Text size="sm" c="var(--app-text-muted)" maw={420} mx="auto" mt={4}>
                    {description}
                </Text>
            )}
            {action && (
                <Group justify="center" mt="md">
                    {action}
                </Group>
            )}
        </div>
    );
}

export function ErrorAlert({ error, title = "Не вдалося завантажити дані" }: { error: unknown; title?: string }) {
    return (
        <Alert color="red" variant="light" title={title} icon={<IconAlertCircle size={18} />} radius="md">
            {describeError(error)}
        </Alert>
    );
}

/** Lines that span the whole width while data is loading; keeps layout from jumping. */
export function LoadingLines({ rows = 4 }: { rows?: number }) {
    return (
        <Stack gap="sm" role="status" aria-live="polite">
            <span className="sr-only">Завантаження</span>
            {Array.from({ length: rows }, (_, index) => (
                <Skeleton key={index} height={14} radius="sm" width={`${100 - index * 8}%`} />
            ))}
        </Stack>
    );
}

/** Placeholder grid of cards while a list of cards loads. */
export function LoadingCards({ count = 3, height = 120 }: { count?: number; height?: number }) {
    return (
        <div
            role="status"
            aria-live="polite"
            style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}
        >
            <span className="sr-only">Завантаження</span>
            {Array.from({ length: count }, (_, index) => (
                <Skeleton key={index} height={height} radius="lg" />
            ))}
        </div>
    );
}

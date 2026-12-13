import type { ReactNode } from "react";

/**
 * A page's emoji in a list: a 16 px slot, hidden from screen readers because the title next to it carries the name.
 * Renders nothing for a page without an icon, so the row keeps its usual look.
 */
export function PageEmoji({ icon, className }: { icon?: string; className?: string }) {
    if (!icon) return null;
    return (
        <span className={className ? `page-emoji ${className}` : "page-emoji"} aria-hidden="true">
            {icon}
        </span>
    );
}

/** A title with the page's emoji in front of it, or the title alone when the page has no icon. */
export function withPageIcon(icon: string | undefined, title: string): ReactNode {
    if (!icon) return title;
    return (
        <>
            <PageEmoji icon={icon} />
            {title}
        </>
    );
}

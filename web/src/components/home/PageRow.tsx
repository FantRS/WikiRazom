import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Skeleton } from "@mantine/core";
import { IconFileText } from "@tabler/icons-react";
import { PageEmoji } from "../page/PageEmoji";

type RowTarget = { to: string; href?: undefined } | { href: string; to?: undefined };

type CompactRowProps = RowTarget & {
    icon?: ReactNode;
    title: string;
    /** Right-aligned faint text, e.g. who and when. */
    meta?: ReactNode;
    /** Trailing chips or icons after the meta. */
    end?: ReactNode;
    /** 44px row for the primary list of a screen; the default 36px suits side blocks. */
    roomy?: boolean;
    /** Accessible name for an external link. */
    ariaLabel?: string;
    sameTab?: boolean;
};

/** One compact row inside a flush Surface: icon, truncating title, faint meta on the right. The whole row is the link. */
export function CompactRow({ to, href, icon, title, meta, end, roomy, ariaLabel, sameTab }: CompactRowProps) {
    const className = `list-row home-row${roomy ? " is-roomy" : ""}`;
    const content = (
        <>
            {icon !== undefined && (
                <span className="home-row-icon" aria-hidden>
                    {icon}
                </span>
            )}
            <span className="home-row-title" title={title}>
                {title}
            </span>
            {meta !== undefined && meta !== null && <span className="home-row-meta">{meta}</span>}
            {end !== undefined && end !== null && <span className="home-row-end">{end}</span>}
        </>
    );
    if (href !== undefined) {
        return (
            <a className={className} href={href} target={sameTab ? undefined : "_blank"} rel={sameTab ? undefined : "noopener noreferrer"} aria-label={ariaLabel}>
                {content}
            </a>
        );
    }
    return (
        <Link to={to ?? ""} className={className}>
            {content}
        </Link>
    );
}

interface PageRowProps {
    pageId: string;
    title: string;
    /** The page's emoji, shown in place of the document glyph. */
    icon?: string;
    meta?: ReactNode;
    end?: ReactNode;
    roomy?: boolean;
}

/** A page as a compact row, linking to the page screen. */
export function PageRow({ pageId, title, icon, meta, end, roomy }: PageRowProps) {
    return (
        <CompactRow
            to={`/p/${pageId}`}
            icon={icon ? <PageEmoji icon={icon} /> : <IconFileText size={16} stroke={1.6} />}
            title={title || "Без назви"}
            meta={meta}
            end={end}
            roomy={roomy}
        />
    );
}

/** Placeholder rows with the same height as the final rows, so the block does not jump when data arrives. */
export function CompactRowsSkeleton({ rows = 3, roomy }: { rows?: number; roomy?: boolean }) {
    return (
        <div aria-busy="true">
            {Array.from({ length: rows }, (_, index) => (
                <div key={index} className={`list-row home-row home-row-skeleton${roomy ? " is-roomy" : ""}`} aria-hidden>
                    <Skeleton height={16} width={16} radius="sm" />
                    <div className="home-skel-title">
                        <Skeleton height={12} width={`${70 - index * 10}%`} radius="sm" />
                    </div>
                    <Skeleton height={10} width={48} radius="sm" />
                </div>
            ))}
        </div>
    );
}

/** Quiet empty or unavailable state for a side block: no red, no dashed box. */
export function QuietEmpty({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
    return (
        <div className="home-quiet">
            {icon !== undefined && (
                <span className="home-quiet-icon" aria-hidden>
                    {icon}
                </span>
            )}
            <span>{children}</span>
        </div>
    );
}

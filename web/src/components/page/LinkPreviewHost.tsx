import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Popover, Skeleton, Stack } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { formatRelative } from "../../format";
import { previewPageId } from "../../editor/readmode/links";
import { loadPreview, type PagePreview } from "../../editor/readmode/previewCache";
import { ActorName } from "../Badges";
import { SpaceIcon } from "../SpaceIcon";

/** Pointer: pause before the card opens, so passing over a link does not flash a card. */
const HOVER_DELAY_MS = 350;
/** Keyboard focus on a link: a longer pause, since focus moves through links on purpose. */
const FOCUS_DELAY_MS = 500;
/** Grace period after the pointer leaves the link, so it can travel onto the card. */
const CLOSE_DELAY_MS = 120;

interface OpenPreview {
    pageId: string;
    /** Where the link is on screen when the card opens. The card closes when the page scrolls. */
    top: number;
    left: number;
    width: number;
    height: number;
}

/**
 * Hover card for a link to another page of the wiki, in the read mode of a page. Opens after a pause on pointer hover or
 * after a keyboard focus, closes when the pointer or focus leaves, on Esc and on scroll. Pointer devices only (touch
 * screens have no hover). A page that cannot be shown opens no card and no message.
 */
export function LinkPreviewHost({ rootRef, enabled }: { rootRef: RefObject<HTMLDivElement | null>; enabled: boolean }) {
    const pointer = useMediaQuery("(hover: hover) and (pointer: fine)") ?? false;
    const [open, setOpen] = useState<OpenPreview | null>(null);
    const timers = useRef({ open: 0, close: 0 });
    const isOpen = open !== null;

    const cancelClose = useCallback(() => window.clearTimeout(timers.current.close), []);
    const close = useCallback(() => {
        window.clearTimeout(timers.current.open);
        window.clearTimeout(timers.current.close);
        setOpen(null);
    }, []);
    const scheduleClose = useCallback(() => {
        window.clearTimeout(timers.current.close);
        timers.current.close = window.setTimeout(() => setOpen(null), CLOSE_DELAY_MS);
    }, []);

    useEffect(() => {
        const root = rootRef.current;
        if (!enabled || !pointer || !root) return;
        let anchor: HTMLAnchorElement | null = null;

        // The link under the target, when it leads to a page of this wiki.
        const pageLinkOf = (target: EventTarget | null): HTMLAnchorElement | null => {
            const link = target instanceof Element ? target.closest("a[href]") : null;
            return link instanceof HTMLAnchorElement && root.contains(link) && previewPageId(link.getAttribute("href")) ? link : null;
        };

        const begin = (link: HTMLAnchorElement, delay: number) => {
            if (link === anchor) return;
            anchor = link;
            window.clearTimeout(timers.current.close);
            window.clearTimeout(timers.current.open);
            timers.current.open = window.setTimeout(() => {
                const pageId = previewPageId(link.getAttribute("href"));
                if (!pageId || !link.isConnected) return;
                const rect = link.getBoundingClientRect();
                setOpen({ pageId, top: rect.top, left: rect.left, width: rect.width, height: rect.height });
            }, delay);
        };

        const end = (link: HTMLAnchorElement) => {
            if (link !== anchor) return;
            anchor = null;
            window.clearTimeout(timers.current.open);
            scheduleClose();
        };

        const onMouseOver = (event: MouseEvent) => {
            const link = pageLinkOf(event.target);
            if (link) begin(link, HOVER_DELAY_MS);
        };
        const onMouseOut = (event: MouseEvent) => {
            const link = pageLinkOf(event.target);
            if (!link || (event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) return;
            end(link);
        };
        const onFocusIn = (event: FocusEvent) => {
            const link = pageLinkOf(event.target);
            if (link) begin(link, FOCUS_DELAY_MS);
        };
        const onFocusOut = (event: FocusEvent) => {
            const link = pageLinkOf(event.target);
            if (link) end(link);
        };

        root.addEventListener("mouseover", onMouseOver);
        root.addEventListener("mouseout", onMouseOut);
        root.addEventListener("focusin", onFocusIn);
        root.addEventListener("focusout", onFocusOut);
        window.addEventListener("scroll", close, { capture: true, passive: true });

        return () => {
            root.removeEventListener("mouseover", onMouseOver);
            root.removeEventListener("mouseout", onMouseOut);
            root.removeEventListener("focusin", onFocusIn);
            root.removeEventListener("focusout", onFocusOut);
            window.removeEventListener("scroll", close, { capture: true });
            window.clearTimeout(timers.current.open);
            window.clearTimeout(timers.current.close);
            setOpen(null);
        };
    }, [rootRef, enabled, pointer, close, scheduleClose]);

    // Esc closes an open card and keeps the page where it is. Focus mode leaves Esc to a card that is open.
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") close();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [isOpen, close]);

    if (!enabled || !open) return null;

    return (
        <Popover
            opened
            position="bottom-start"
            offset={6}
            width={360}
            radius={12}
            shadow="lg"
            withArrow={false}
            withRoles={false}
            transitionProps={{ transition: "fade", duration: 120 }}
            onChange={(next) => {
                if (!next) close();
            }}
        >
            <Popover.Target>
                <span
                    aria-hidden="true"
                    style={{ position: "fixed", top: open.top, left: open.left, width: open.width, height: open.height, pointerEvents: "none" }}
                />
            </Popover.Target>
            <Popover.Dropdown className="readmode-preview" onMouseEnter={cancelClose} onMouseLeave={scheduleClose}>
                <PreviewCard key={open.pageId} pageId={open.pageId} onHidden={close} />
            </Popover.Dropdown>
        </Popover>
    );
}

function PreviewCard({ pageId, onHidden }: { pageId: string; onHidden: () => void }) {
    const [preview, setPreview] = useState<PagePreview | null>(null);

    useEffect(() => {
        let alive = true;
        void loadPreview(pageId).then((next) => {
            if (!alive) return;
            if (next.kind === "page") setPreview(next);
            else onHidden();
        });
        return () => {
            alive = false;
        };
    }, [pageId, onHidden]);

    if (!preview) {
        return (
            <Stack gap={8} aria-busy="true">
                <Skeleton height={12} width="40%" radius="sm" />
                <Skeleton height={16} radius="sm" />
                <Skeleton height={12} radius="sm" />
                <Skeleton height={12} width="70%" radius="sm" />
            </Stack>
        );
    }

    return (
        <>
            <div className="readmode-preview-head">
                <SpaceIcon value={preview.space.icon} size={20} />
                <span className="readmode-preview-space">{preview.space.name}</span>
            </div>
            <div className="readmode-preview-title">{preview.title}</div>
            {preview.excerpt && <div className="readmode-preview-excerpt">{preview.excerpt}</div>}
            <div className="readmode-preview-foot">
                {preview.owner && <ActorName actor={preview.owner} size="xs" />}
                <span className="readmode-preview-meta">оновлено {formatRelative(preview.updatedAt)}</span>
            </div>
        </>
    );
}

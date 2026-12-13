import { useEffect, useState } from "react";
import { ActionIcon, Tooltip } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconHash } from "@tabler/icons-react";
import { notifyError, notifySuccess } from "../../notify";

interface Anchor {
    el: HTMLElement;
    slug: string;
    top: number;
    left: number;
}

const BUTTON_SIZE = 24;

/** Where the "#" button sits: left of the heading, level with its first line. Null when the heading is off screen. */
function placeAnchor(el: HTMLElement, slug: string): Anchor | null {
    const rect = el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return null;
    return {
        el,
        slug,
        top: rect.top + Math.max(0, (Math.min(rect.height, 40) - BUTTON_SIZE) / 2),
        left: rect.left - BUTTON_SIZE - 8,
    };
}

/**
 * Hover "#" next to a heading of the rendered page; copies a link to that section. Mouse users on desktop only:
 * touch screens reach the same link through the share actions.
 */
export function HeadingAnchors({ root, pageId }: { root: HTMLElement | null; pageId: string }) {
    const canHover = useMediaQuery("(hover: hover) and (pointer: fine) and (min-width: 768px)") ?? false;
    const [anchor, setAnchor] = useState<Anchor | null>(null);

    // The closest heading under the pointer shows the button. Leaving the text does not hide it, so the pointer
    // can travel over to the button, which sits outside the text column.
    useEffect(() => {
        if (!root || !canHover) return;
        const onOver = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target.closest("h1, h2, h3") : null;
            const heading = target instanceof HTMLElement && root.contains(target) && target.id ? target : null;
            setAnchor((prev) => {
                if (!heading) return null;
                if (prev?.el === heading) return prev;
                return placeAnchor(heading, heading.id);
            });
        };
        root.addEventListener("mouseover", onOver);
        return () => root.removeEventListener("mouseover", onOver);
    }, [root, canHover]);

    // The button is fixed on screen, so it follows its heading while the page scrolls.
    useEffect(() => {
        if (!canHover) return;
        let frame = 0;
        const sync = () => {
            frame = 0;
            setAnchor((prev) => {
                if (!prev) return prev;
                if (!prev.el.isConnected) return null;
                const next = placeAnchor(prev.el, prev.slug);
                if (next && next.top === prev.top && next.left === prev.left) return prev;
                return next;
            });
        };
        const onScroll = () => {
            if (!frame) frame = requestAnimationFrame(sync);
        };
        window.addEventListener("scroll", onScroll, { passive: true });
        return () => {
            window.removeEventListener("scroll", onScroll);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [canHover]);

    if (!canHover || !anchor) return null;

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(`${window.location.origin}/p/${pageId}#${anchor.slug}`);
            notifySuccess("Посилання на розділ скопійовано", "Скопійовано");
        } catch (error) {
            notifyError(error, "Не вдалося скопіювати посилання");
        }
    };

    return (
        <Tooltip label="Копіювати посилання на розділ" withArrow position="top">
            <ActionIcon
                size={BUTTON_SIZE}
                variant="subtle"
                color="gray"
                className="heading-anchor"
                aria-label="Копіювати посилання на розділ"
                style={{ top: anchor.top, left: anchor.left }}
                onClick={() => void copy()}
            >
                <IconHash size={14} stroke={1.8} />
            </ActionIcon>
        </Tooltip>
    );
}

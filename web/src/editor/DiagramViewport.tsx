/*
 * Pan and zoom surface for a diagram in full-screen view. The wheel (and a trackpad pinch, which arrives as a wheel with
 * ctrlKey) zooms around the pointer; a drag pans; two fingers pinch. Zoom buttons and a reset sit in a toolbar above.
 * The content is transformed, not re-rendered, so the diagram stays sharp at every size.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { IconMinus, IconPlus, IconRefresh } from "@tabler/icons-react";

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const BUTTON_STEP = 1.25;

interface View {
    scale: number;
    x: number;
    y: number;
}

const START: View = { scale: 1, x: 0, y: 0 };

function clampScale(scale: number): number {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Scales the view by `factor` around a point given in the viewport's own coordinates; the point stays under the pointer. */
function zoomAround(view: View, factor: number, px: number, py: number): View {
    const scale = clampScale(view.scale * factor);
    const ratio = scale / view.scale;
    return { scale, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio };
}

export interface DiagramViewportProps {
    children: ReactNode;
    /** Label of the region for screen readers. */
    label: string;
}

export function DiagramViewport({ children, label }: DiagramViewportProps) {
    const viewportRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View>(START);
    // The latest view for event handlers, which run between renders.
    const viewRef = useRef(view);
    viewRef.current = view;
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const drag = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null);
    const pinchDistance = useRef(0);

    // Wheel needs a non-passive listener to stop the page from scrolling while the diagram zooms.
    useEffect(() => {
        const element = viewportRef.current;
        if (!element) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            // A pinch on a trackpad reports small deltas with ctrlKey; a mouse wheel reports whole notches.
            const sensitivity = event.ctrlKey ? 0.01 : 0.0015;
            const factor = Math.exp(-event.deltaY * sensitivity);
            setView((current) => zoomAround(current, factor, event.clientX - rect.left, event.clientY - rect.top));
        };
        element.addEventListener("wheel", onWheel, { passive: false });
        return () => element.removeEventListener("wheel", onWheel);
    }, []);

    const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button > 0 && event.pointerType === "mouse") return;
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        viewportRef.current?.setPointerCapture(event.pointerId);
        if (pointers.current.size === 1) {
            drag.current = { x: event.clientX, y: event.clientY, originX: viewRef.current.x, originY: viewRef.current.y };
        } else if (pointers.current.size === 2) {
            const [a, b] = Array.from(pointers.current.values());
            pinchDistance.current = Math.hypot(a.x - b.x, a.y - b.y);
            drag.current = null;
        }
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const known = pointers.current.get(event.pointerId);
        if (!known) return;
        known.x = event.clientX;
        known.y = event.clientY;

        if (pointers.current.size >= 2) {
            const [a, b] = Array.from(pointers.current.values());
            const distance = Math.hypot(a.x - b.x, a.y - b.y);
            if (pinchDistance.current > 0 && distance > 0) {
                const rect = viewportRef.current?.getBoundingClientRect();
                const midX = (a.x + b.x) / 2 - (rect?.left ?? 0);
                const midY = (a.y + b.y) / 2 - (rect?.top ?? 0);
                const factor = distance / pinchDistance.current;
                setView((current) => zoomAround(current, factor, midX, midY));
            }
            pinchDistance.current = distance;
            return;
        }

        if (drag.current) {
            const origin = drag.current;
            setView((current) => ({ ...current, x: origin.originX + (event.clientX - origin.x), y: origin.originY + (event.clientY - origin.y) }));
        }
    };

    const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
        pointers.current.delete(event.pointerId);
        if (viewportRef.current?.hasPointerCapture(event.pointerId)) viewportRef.current.releasePointerCapture(event.pointerId);
        if (pointers.current.size === 1) {
            // One finger left after a pinch: pan from where it is now, not from where the first finger started.
            const [only] = Array.from(pointers.current.values());
            drag.current = { x: only.x, y: only.y, originX: viewRef.current.x, originY: viewRef.current.y };
        }
        if (pointers.current.size === 0) drag.current = null;
        pinchDistance.current = 0;
    };

    const zoomByButton = (factor: number) => {
        const element = viewportRef.current;
        const width = element?.clientWidth ?? 0;
        const height = element?.clientHeight ?? 0;
        setView((current) => zoomAround(current, factor, width / 2, height / 2));
    };

    const percent = Math.round(view.scale * 100);

    return (
        <div className="editor-diagram-viewer">
            <Group gap={4} wrap="nowrap" className="editor-diagram-toolbar" aria-label="Масштаб діаграми">
                <Tooltip label="Зменшити">
                    <ActionIcon variant="default" size={30} aria-label="Зменшити" disabled={view.scale <= MIN_SCALE} onClick={() => zoomByButton(1 / BUTTON_STEP)}>
                        <IconMinus size={16} />
                    </ActionIcon>
                </Tooltip>
                <Text size="sm" c="var(--app-text-muted)" miw={52} ta="center" aria-live="polite" className="editor-diagram-percent">
                    {percent}%
                </Text>
                <Tooltip label="Збільшити">
                    <ActionIcon variant="default" size={30} aria-label="Збільшити" disabled={view.scale >= MAX_SCALE} onClick={() => zoomByButton(BUTTON_STEP)}>
                        <IconPlus size={16} />
                    </ActionIcon>
                </Tooltip>
                <Tooltip label="Скинути масштаб">
                    <ActionIcon variant="default" size={30} aria-label="Скинути масштаб" onClick={() => setView(START)}>
                        <IconRefresh size={16} />
                    </ActionIcon>
                </Tooltip>
                <Text size="xs" c="var(--app-text-faint)" className="editor-diagram-hint">
                    Колесо миші або щипок масштабують, перетягування пересуває
                </Text>
            </Group>
            <div
                ref={viewportRef}
                className="editor-diagram-viewport"
                role="group"
                aria-label={label}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onDoubleClick={() => setView(START)}
            >
                <div className="editor-diagram-content" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
                    {children}
                </div>
            </div>
        </div>
    );
}

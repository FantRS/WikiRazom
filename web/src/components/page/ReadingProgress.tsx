import { useEffect, useRef } from "react";

/**
 * Thin accent bar across the top of the main area (between the sidebar and the window edge) showing how far
 * the reader is through the article body. Driven by scroll position, with no animation to respect reduced motion.
 */
export function ReadingProgress({ target }: { target: HTMLElement | null }) {
    const barRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!target) return;
        let frame = 0;
        const update = () => {
            frame = 0;
            const bar = barRef.current;
            if (!bar) return;
            const rect = target.getBoundingClientRect();
            // 0 while the top of the body is below the viewport top, 1 once its bottom reaches the viewport bottom.
            const scrollable = rect.height - window.innerHeight;
            const raw = scrollable > 0 ? -rect.top / scrollable : rect.top < 0 ? 1 : 0;
            bar.style.transform = `scaleX(${Math.min(1, Math.max(0, raw))})`;
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        // The body grows when images, charts and diagrams load, so its size changes are followed too.
        const observer = new ResizeObserver(schedule);
        observer.observe(target);
        window.addEventListener("scroll", schedule, { passive: true });
        window.addEventListener("resize", schedule);
        update();
        return () => {
            observer.disconnect();
            window.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [target]);

    return <div ref={barRef} className="page-progress" aria-hidden="true" />;
}

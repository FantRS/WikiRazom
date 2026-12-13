import type { ReactNode } from "react";

export interface IllustrationProps {
    /** Width in px. The height follows the 4:3 canvas. */
    size?: number;
    className?: string;
}

interface FrameProps extends IllustrationProps {
    children: ReactNode;
}

/**
 * Shared canvas for every illustration. Decorative, so screen readers skip it; the text beside it carries the meaning.
 * Colours come from the classes in styles/illustrations.css (tokens only), never from SVG attributes, so both themes follow the app.
 */
export function IllustrationFrame({ size = 160, className, children }: FrameProps) {
    return (
        <svg
            className={className ? `ill ${className}` : "ill"}
            viewBox="0 0 160 120"
            width={size}
            height={Math.round((size * 3) / 4)}
            aria-hidden="true"
            focusable="false"
        >
            {children}
        </svg>
    );
}

/** Soft ground line that every illustration stands on. */
export function Ground() {
    return <ellipse className="ill-ground" cx={80} cy={108} rx={58} ry={5} />;
}

/** Four-point sparkle, the small mark from the WikiRazom visiting card. */
export function Sparkle({ x, y, r = 4, delay = 0 }: { x: number; y: number; r?: number; delay?: number }) {
    const d = `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;
    // The twinkle runs only under prefers-reduced-motion: no-preference (see illustrations.css); the delay keeps sparkles out of step.
    return <path className="ill-spark ill-twinkle" d={d} style={{ animationDelay: `${delay}s` }} />;
}

/** Small dot, the second kind of decoration next to sparkles. */
export function Dot({ x, y, r = 1.6 }: { x: number; y: number; r?: number }) {
    return <circle className="ill-dot" cx={x} cy={y} r={r} />;
}

/** Closed five-point star path centred on (cx, cy). Used as a path so it can be dashed or filled. */
export function starPath(cx: number, cy: number, outer: number, inner: number): string {
    const points: string[] = [];
    for (let i = 0; i < 10; i += 1) {
        const radius = i % 2 === 0 ? outer : inner;
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        points.push(`${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`);
    }
    return `M${points.join("L")}Z`;
}

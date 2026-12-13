import { useEffect, useRef, useState } from "react";
import { animate, useReducedMotion } from "motion/react";
import { EASE, MOTION } from "./tokens";

const numberFormat = new Intl.NumberFormat("uk-UA");

/**
 * Counts from 0 up to `value` (200 ms ease-out) the first time it appears. A later change of `value`, or a re-render,
 * shows the new number at once, so the count never replays. Reduced motion shows the number at once.
 * Digits are tabular (tabular-nums), so the width does not jitter while counting.
 */
export function CountUp({ value }: { value: number }) {
    const reduce = useReducedMotion();
    const [shown, setShown] = useState(() => (reduce ? value : 0));
    // Set only when the first count finishes. A cleanup that stops it early (StrictMode, or a value change) leaves it false.
    const countedRef = useRef(false);

    useEffect(() => {
        if (countedRef.current || reduce) {
            setShown(value);
            return;
        }
        const controls = animate(0, value, {
            duration: MOTION.count,
            ease: EASE,
            onUpdate: (latest) => setShown(Math.round(latest)),
            onComplete: () => {
                countedRef.current = true;
            },
        });
        return () => controls.stop();
    }, [value, reduce]);

    return <span style={{ fontVariantNumeric: "tabular-nums" }}>{numberFormat.format(shown)}</span>;
}

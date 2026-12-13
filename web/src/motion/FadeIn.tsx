import { useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { EASE, ITEM_OFFSET, MOTION } from "./tokens";

/** Enter keys that already played in this page session. A remounted item (for example a reopened drawer) stays still. */
const played = new Set<string>();

interface FadeInProps {
    children: ReactNode;
    className?: string;
    /** Items keyed like this animate in once per page load. Without it, every mount animates. */
    enterKey?: string;
}

/** Fades in and rises 6 px to rest on mount (180 ms ease-out). Transform and opacity only. Off under reduced motion. */
export function FadeIn({ children, className, enterKey }: FadeInProps) {
    const reduce = useReducedMotion();
    // Decided once, on mount: a key that already played shows at rest.
    const [skip] = useState(() => Boolean(reduce) || (enterKey !== undefined && played.has(enterKey)));

    useEffect(() => {
        if (enterKey !== undefined) played.add(enterKey);
    }, [enterKey]);

    return (
        <motion.div
            className={className}
            initial={skip ? false : { opacity: 0, y: ITEM_OFFSET }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: MOTION.enter, ease: EASE }}
        >
            {children}
        </motion.div>
    );
}

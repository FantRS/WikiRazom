import { useCallback, useEffect, useRef } from "react";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { useReducedMotion } from "motion/react";
import { LIST_ANIMATION } from "./tokens";

/**
 * Ref for a list container. Its rows animate in when the list first shows them (auto-animate, LIST_ANIMATION). Once the
 * container has held rows, the list is settled: later additions, removals and reorders happen at once, so the list does
 * not move under the person's pointer on every refresh. Off under prefers-reduced-motion.
 */
export function useListMotion<T extends HTMLElement>() {
    const [autoRef, setEnabled] = useAutoAnimate<T>(LIST_ANIMATION);
    const reduce = useReducedMotion();
    const elementRef = useRef<T | null>(null);
    // Set for good on the first render that shows rows.
    const settled = useRef(false);

    const ref = useCallback(
        (element: T | null) => {
            elementRef.current = element;
            autoRef(element);
        },
        [autoRef],
    );

    // Runs after every render. The rows of the first load are animated by auto-animate's mutation observer before this
    // effect runs, so turning animation off here does not cut them short.
    useEffect(() => {
        const element = elementRef.current;
        if (!settled.current && element && element.children.length > 0) settled.current = true;
        setEnabled(!reduce && !settled.current);
    });

    return ref;
}

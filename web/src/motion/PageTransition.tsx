import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { beginRouteProgress, cancelRouteProgress, finishRouteProgress } from "./routeProgress";
import { EASE, ENTER_OFFSET, MOTION } from "./tokens";

interface PageTransitionProps {
    /** Changes on every route change (the pathname). The outgoing page fades out, then the incoming one rises in. */
    routeKey: string;
    /** Shown while a lazy route chunk loads. */
    fallback: ReactNode;
    /** The matched child route, taken with useOutlet() so an exiting page keeps its own content. */
    children: ReactNode;
}

/**
 * Route motion for the app shell. The outgoing page fades out (120 ms) while the incoming page rises in (180 ms, 8 px).
 * mode="popLayout" lifts the leaving page out of the flow, so the new page mounts at once: no blank gap, and its data
 * starts loading without waiting for the exit. The top progress bar starts when the pathname changes and completes once
 * the new page has rendered after its lazy chunk loads.
 */
export function PageTransition({ routeKey, fallback, children }: PageTransitionProps) {
    const reduce = useReducedMotion();
    const lastKeyRef = useRef(routeKey);

    // Layout effect: it runs before the passive effects of the same commit. RouteReady finishes the bar from a passive
    // effect of the new page, so the bar started here is always completed by a later effect, never by this commit.
    useLayoutEffect(() => {
        if (lastKeyRef.current === routeKey) return;
        lastKeyRef.current = routeKey;
        beginRouteProgress();
    }, [routeKey]);

    // Never leave the bar running when the shell goes away (sign-out, redirect to the login page).
    useEffect(() => cancelRouteProgress, []);

    return (
        <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
                key={routeKey}
                initial={reduce ? false : { opacity: 0, y: ENTER_OFFSET }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: reduce ? 0 : MOTION.exit, ease: EASE } }}
                transition={{ duration: reduce ? 0 : MOTION.enter, ease: EASE }}
            >
                <RouteArrival />
                <Suspense fallback={fallback}>
                    {children}
                    <RouteReady />
                </Suspense>
            </motion.div>
        </AnimatePresence>
    );
}

/** A new page arrived: back to the top, unless the link targets an anchor on the page. */
function RouteArrival() {
    const { hash } = useLocation();
    // Read once for this mount: the arrival decision belongs to the navigation that created the page.
    const [arrivalHash] = useState(hash);

    useLayoutEffect(() => {
        if (!arrivalHash) window.scrollTo(0, 0);
    }, [arrivalHash]);

    return null;
}

/** Mounts only once the page has rendered (a suspended lazy chunk keeps it out of the tree), then completes the bar. */
function RouteReady() {
    useEffect(() => {
        finishRouteProgress();
    }, []);
    return null;
}

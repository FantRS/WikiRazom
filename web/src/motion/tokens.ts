/*
 * Motion tokens: the one place for durations, distances and easing. Almost every value sits in the 120-200 ms band from
 * docs/design-system.md (rule 10); the star pop keeps its 220 ms from the brief. Every animation moves only transform and
 * opacity, so nothing reflows, and no animation delays an action: a route change and a save never wait for motion.
 * Reduced motion is handled where each token is used (MotionConfig, useReducedMotion, the list hook) and in styles.css.
 */

/** Durations in seconds (motion/react). */
export const MOTION = {
    /** Route exit: fade only, so the next page is never kept waiting. */
    exit: 0.12,
    /** Route, panel and list arrival: opacity 0 to 1 while rising. */
    enter: 0.18,
    /** The "Збережено" check mark: a short fade with a small scale-in. */
    saved: 0.16,
    /** Star pop when a page is added to favourites (brief: 220 ms). */
    pop: 0.22,
    /** Stat number count-up on first appearance. */
    count: 0.2,
} as const;

/** The one easing for entering and leaving elements. */
export const EASE = "easeOut" as const;

/** How far a whole page rises on arrival, in px. */
export const ENTER_OFFSET = 8;

/** How far a single item (a list row, a feed card) rises on arrival, in px. Smaller: items are dense. */
export const ITEM_OFFSET = 6;

/** auto-animate options for lists (add, remove, reorder): 180 ms ease-out. */
export const LIST_ANIMATION = { duration: 180, easing: "ease-out" } as const;

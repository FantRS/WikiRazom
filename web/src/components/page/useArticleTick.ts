import { useEffect, useState } from "react";

/**
 * A number that changes whenever the article's layout may have moved: its size changed (ResizeObserver) or an image inside
 * it loaded. Components that measure blocks read it as a dependency, so they measure again on those events and never poll.
 */
export function useArticleTick(article: HTMLElement | null): number {
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (!article) return;
        const bump = () => setTick((value) => value + 1);
        const observer = new ResizeObserver(bump);
        observer.observe(article);
        // Image loads do not resize the article until they finish; capture so the event from any descendant is seen.
        article.addEventListener("load", bump, true);
        return () => {
            observer.disconnect();
            article.removeEventListener("load", bump, true);
        };
    }, [article]);

    return tick;
}

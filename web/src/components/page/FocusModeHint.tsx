import { useEffect, useState } from "react";

/** How long the hint stays fully visible: when focus mode starts, and after every movement of the mouse. */
const AWAKE_MS = 3000;

/**
 * The way out of focus mode for a reader who forgot the key: a pill in the top-right corner. Fully visible for a few
 * seconds, then faint, and back to full strength on mouse movement, hover or keyboard focus. A plain button, so the
 * keyboard reaches it too.
 */
export function FocusModeHint({ onExit }: { onExit: () => void }) {
    const [awake, setAwake] = useState(true);

    useEffect(() => {
        let timer = window.setTimeout(() => setAwake(false), AWAKE_MS);
        const wake = () => {
            setAwake(true);
            window.clearTimeout(timer);
            timer = window.setTimeout(() => setAwake(false), AWAKE_MS);
        };
        window.addEventListener("mousemove", wake, { passive: true });
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener("mousemove", wake);
        };
    }, []);

    return (
        <button type="button" className={`focus-mode-hint${awake ? " is-awake" : ""}`} onClick={onExit}>
            Вийти з режиму фокусу · Esc
        </button>
    );
}

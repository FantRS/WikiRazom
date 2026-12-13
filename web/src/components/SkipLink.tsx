import type { MouseEvent } from "react";

/**
 * First stop of the Tab order: jumps over the sidebar and header to the main content. Hidden until it gets focus
 * (styles/a11y.css). The target is focused, not only scrolled to, so the next Tab continues inside the content.
 */
export function SkipLink() {
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
        const main = document.getElementById("main-content");
        if (!main) return;
        event.preventDefault();
        main.focus();
    };

    return (
        <a href="#main-content" className="skip-link" onClick={onClick}>
            Перейти до вмісту
        </a>
    );
}

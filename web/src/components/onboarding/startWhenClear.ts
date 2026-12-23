import { OPEN_DIALOG_SELECTOR } from "./tourRules";

// Спостерігаємо за діалогами тільки тоді, коли інше вікно вже блокує показ.
export function startWhenClear(start: () => void): () => void {
    if (!document.querySelector(OPEN_DIALOG_SELECTOR)) {
        start();
        return () => {};
    }

    const observer = new MutationObserver(() => {
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) return;
        observer.disconnect();
        start();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["aria-modal"] });
    return () => observer.disconnect();
}

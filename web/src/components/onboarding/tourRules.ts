// When the first-login dialog may open by itself. Звичайні посилання на простір не запускають інструкцію.

/** Pathname of the home page: the dialog opens once the home page is on screen. */
export const HOME_PATH = "/";

/** Mantine modals and the tour's own tip mark themselves like this; the dialog waits until none is open. */
export const OPEN_DIALOG_SELECTOR = '[aria-modal="true"]';

export interface AutoStartInput {
    /** Me.tourSeen. Only an explicit false starts the tour: undefined means an older server, which must not show it. */
    tourSeen: boolean | undefined;
    pathname: string;
    search?: string;
    /** The automatic run already happened in this page session, so it never repeats after a dismissal. */
    alreadyStarted: boolean;
}

export function shouldAutoStart(input: AutoStartInput): boolean {
    if (input.tourSeen !== false || input.alreadyStarted) return false;
    return input.pathname === HOME_PATH ||
        (/^\/s\/[^/]+\/?$/.test(input.pathname) && new URLSearchParams(input.search).get("welcome") === "1");
}

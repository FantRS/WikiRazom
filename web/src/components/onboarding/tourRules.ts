// When the first-login dialog may open by itself. Pure, so the conditions are tested without a browser.

/** Pathname of the home page: the dialog opens once the home page is on screen. */
export const HOME_PATH = "/";

/** Mantine modals and the tour's own tip mark themselves like this; the dialog waits until none is open. */
export const OPEN_DIALOG_SELECTOR = '[aria-modal="true"]';

export interface AutoStartInput {
    /** Me.tourSeen. Only an explicit false starts the tour: undefined means an older server, which must not show it. */
    tourSeen: boolean | undefined;
    pathname: string;
    /** The automatic run already happened in this page session, so it never repeats after a dismissal. */
    alreadyStarted: boolean;
}

export function shouldAutoStart(input: AutoStartInput): boolean {
    return input.tourSeen === false && input.pathname === HOME_PATH && !input.alreadyStarted;
}

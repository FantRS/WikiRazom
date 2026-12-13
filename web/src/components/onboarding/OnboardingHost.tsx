import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../../api";
import { useAuth } from "../AuthContext";
import { notifyWarning } from "../../notify";
import { ONBOARDING_EVENT, type OnboardingMode, type OnboardingOrigin, type OnboardingRequest } from "./events";
import { ProductTour } from "./ProductTour";
import { SLIDES } from "./slides";
import { SlidesDialog } from "./SlidesDialog";
import { OPEN_DIALOG_SELECTOR, shouldAutoStart } from "./tourRules";

/** The first-login dialog waits this long after the home page is on screen. */
const AUTO_START_DELAY_MS = 700;
/** While another dialog is open, the check is repeated at this interval. */
const RETRY_MS = 1000;

interface Session {
    mode: OnboardingMode;
    origin: OnboardingOrigin;
}

/**
 * Owns the onboarding for the signed-in app: the first-login run on the home page, and the re-runs that the help page and
 * the palette start with an event. Only the automatic run records the flag (users.tour_seen_at) when it ends.
 */
export function OnboardingHost() {
    const { me, setMe } = useAuth();
    const location = useLocation();
    const [session, setSession] = useState<Session | null>(null);
    const [slide, setSlide] = useState(0);
    // Set once the automatic run has been offered in this page session, so a dismissal never brings it back.
    const autoStartedRef = useRef(false);

    // Help page, palette, and any other entry point.
    useEffect(() => {
        const onRequest = (event: Event) => {
            const detail = (event as CustomEvent<OnboardingRequest>).detail;
            if (!detail) return;
            if (detail.mode === "slides") setSlide(Math.min(Math.max(detail.slide ?? 0, 0), SLIDES.length - 1));
            setSession({ mode: detail.mode, origin: detail.origin });
        };
        window.addEventListener(ONBOARDING_EVENT, onRequest);
        return () => window.removeEventListener(ONBOARDING_EVENT, onRequest);
    }, []);

    const pathname = location.pathname;
    const tourSeen = me?.tourSeen;
    const autoDue = me !== null && shouldAutoStart({ tourSeen, pathname, alreadyStarted: autoStartedRef.current }) && session === null;

    // Opens the first-login run once the home page has settled. A dialog that is already open is waited for, not covered.
    useEffect(() => {
        if (!autoDue) return;
        let timer = 0;
        const tryStart = () => {
            if (document.querySelector(OPEN_DIALOG_SELECTOR)) {
                timer = window.setTimeout(tryStart, RETRY_MS);
                return;
            }
            autoStartedRef.current = true;
            setSlide(0);
            setSession({ mode: "slides", origin: "auto" });
        };
        timer = window.setTimeout(tryStart, AUTO_START_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [autoDue]);

    // Ends the session. The automatic run is recorded at once, so the dialog cannot come back in this session even if the
    // save fails; a failed save only warns, and may bring the dialog back at the next sign-in.
    const finish = useCallback(() => {
        const ended = session;
        setSession(null);
        if (!ended || ended.origin !== "auto" || !me) return;
        setMe({ ...me, tourSeen: true });
        api.markTourSeen().catch(() => {
            notifyWarning("Не вдалося зберегти, що екскурсію пройдено. Вона може з'явитися ще раз при наступному вході.", "Екскурсію не збережено");
        });
    }, [session, me, setMe]);

    const showInterface = useCallback(() => {
        // The tour replaces the dialog and keeps the same origin, so its end is recorded the same way.
        setSession((current) => (current ? { mode: "tour", origin: current.origin } : null));
    }, []);

    if (!me) return null;

    return (
        <>
            <SlidesDialog
                opened={session?.mode === "slides"}
                index={slide}
                onIndexChange={setSlide}
                onSkip={finish}
                onFinish={finish}
                onShowInterface={showInterface}
            />
            {session?.mode === "tour" && <ProductTour onEnd={finish} />}
        </>
    );
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "@mantine/core";
import { isOnScreen, placeTip, unionBox, type Box, type Placement, type Size } from "./tourPlacement";
import { DESKTOP_TOUR, MOBILE_TOUR, stepsWithTargets, type TourStep } from "./tourSteps";
import { OPEN_DIALOG_SELECTOR } from "./tourRules";

/** The layout of a phone: the bottom bar replaces the sidebar (MobileNav.tsx). */
const PHONE_QUERY = "(max-width: 640px)";
/** The steps wait this long at most for the dialog that started the tour to close. */
const DIALOG_WAIT_MS = 2000;
const DIALOG_POLL_MS = 50;
/** One empty list for every render before the steps are chosen, so effects keyed on it do not re-run. */
const NO_STEPS: TourStep[] = [];
/** Tip size before the first measurement; the real size replaces it before the first paint. */
const TIP_FALLBACK: Size = { width: 320, height: 180 };

type EndReason = "finish" | "skip";

function viewportSize(): Size {
    return { width: window.innerWidth, height: window.innerHeight };
}

function boxOf(rect: DOMRect): Box {
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

/** The visible matches of a step's selectors, joined into one box. Null when nothing of the step is on screen. */
function measureStep(step: TourStep): Box | null {
    const size = viewportSize();
    const boxes: Box[] = [];
    for (const selector of step.targets) {
        document.querySelectorAll<HTMLElement>(selector).forEach((element) => {
            const box = boxOf(element.getBoundingClientRect());
            if (isOnScreen(box, size)) boxes.push(box);
        });
    }
    return unionBox(boxes);
}

/** Keys typed into a field belong to the field. */
function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.matches("input, textarea, select");
}

interface ProductTourProps {
    /** "finish": the last step or "Закінчити". "skip": "Пропустити", Esc, or no step left to show. */
    onEnd: (reason: EndReason) => void;
}

/**
 * Spotlight tour over the real interface. A full-screen blocker takes every click, so nothing under the darkening can be
 * used while the tour runs. The frame is a box-shadow around the target: the shadow darkens everything else, and the
 * target itself stays clear. The tip sits beside the target.
 */
export function ProductTour({ onEnd }: ProductTourProps) {
    // The steps are chosen once the dialog that started the tour has left the page. A modal in the DOM hides the bottom bar
    // (mobile.css), so steps chosen earlier would lose their targets. Steps without a visible target are dropped here.
    const [chosen, setChosen] = useState<TourStep[] | null>(null);
    useEffect(() => {
        let timer = 0;
        let waited = 0;
        const choose = () => {
            if (document.querySelector(OPEN_DIALOG_SELECTOR) && waited < DIALOG_WAIT_MS) {
                waited += DIALOG_POLL_MS;
                timer = window.setTimeout(choose, DIALOG_POLL_MS);
                return;
            }
            const phone = window.matchMedia(PHONE_QUERY).matches;
            const size = viewportSize();
            const present = (selector: string) =>
                Array.from(document.querySelectorAll<HTMLElement>(selector)).some((element) => isOnScreen(boxOf(element.getBoundingClientRect()), size));
            setChosen(stepsWithTargets(phone ? MOBILE_TOUR : DESKTOP_TOUR, present));
        };
        choose();
        return () => window.clearTimeout(timer);
    }, []);
    const steps = chosen ?? NO_STEPS;

    const [index, setIndex] = useState(0);
    const [box, setBox] = useState<Box | null>(null);
    const [tipSize, setTipSize] = useState<Size>(TIP_FALLBACK);
    const tipRef = useRef<HTMLDivElement | null>(null);
    const primaryRef = useRef<HTMLButtonElement | null>(null);
    const focusedIndexRef = useRef<number | null>(null);
    const returnFocusRef = useRef<HTMLElement | null>(null);
    const endedRef = useRef(false);
    const endRef = useRef(onEnd);
    endRef.current = onEnd;

    const step = steps[index];
    const last = index === steps.length - 1;

    const finish = useCallback((reason: EndReason) => {
        if (endedRef.current) return;
        endedRef.current = true;
        endRef.current(reason);
    }, []);

    const goNext = useCallback(() => setIndex((current) => Math.min(current + 1, steps.length - 1)), [steps.length]);
    const goPrev = useCallback(() => setIndex((current) => Math.max(current - 1, 0)), []);

    // Re-measures the current step while the page scrolls or resizes. A target that has scrolled away only hides the frame:
    // the step stays, so scrolling during the tour never moves the person to the next step.
    const refresh = useCallback(() => {
        const current = steps[index];
        if (current) setBox(measureStep(current));
    }, [steps, index]);

    // Runs before paint, so the frame never sits on the previous step for a frame. A step with nothing on screen when it
    // starts (the layout changed under the tour) is skipped without a word.
    useLayoutEffect(() => {
        const current = steps[index];
        if (!current) return;
        const first = current.targets.map((selector) => document.querySelector<HTMLElement>(selector)).find((element) => element !== null);
        first?.scrollIntoView({ block: "nearest", inline: "nearest" });
        const measured = measureStep(current);
        setBox(measured);
        if (measured === null) setIndex((i) => i + 1);
    }, [index, steps]);

    // Keeps the frame on its target while the window or the target changes.
    useEffect(() => {
        let frame = 0;
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(refresh);
        };
        window.addEventListener("resize", schedule);
        window.addEventListener("scroll", schedule, { capture: true, passive: true });
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
        if (observer && step) {
            for (const selector of step.targets) document.querySelectorAll(selector).forEach((element) => observer.observe(element));
        }
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("resize", schedule);
            window.removeEventListener("scroll", schedule, { capture: true });
            observer?.disconnect();
        };
    }, [refresh, step]);

    // The tip is measured after each render so its placement uses its real size.
    useLayoutEffect(() => {
        const element = tipRef.current;
        if (!element) return;
        const { offsetWidth: width, offsetHeight: height } = element;
        setTipSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
    });

    // The tour ends by itself when no step is left to show.
    useEffect(() => {
        if (chosen !== null && (chosen.length === 0 || index >= chosen.length)) finish("finish");
    }, [chosen, index, finish]);

    // Esc skips; the arrows move between steps. Capture phase, so the palette and the other shortcuts do not see them.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (isTypingTarget(event.target)) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                finish("skip");
            } else if (event.key === "ArrowRight") {
                event.preventDefault();
                goNext();
            } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                goPrev();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [finish, goNext, goPrev]);

    // Focus stays in the tip: on each new step it goes to the main button, and a focus that lands outside comes back.
    useEffect(() => {
        const onFocusIn = (event: FocusEvent) => {
            if (tipRef.current && !tipRef.current.contains(event.target as Node)) primaryRef.current?.focus();
        };
        document.addEventListener("focusin", onFocusIn);
        return () => document.removeEventListener("focusin", onFocusIn);
    }, []);

    useEffect(() => {
        if (!box || !primaryRef.current || focusedIndexRef.current === index) return;
        focusedIndexRef.current = index;
        primaryRef.current.focus();
    }, [box, index]);

    // Focus goes back to where the person was before the tour. The main area is the fallback, since the opener may be gone.
    useEffect(() => {
        returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        return () => {
            const target = returnFocusRef.current;
            const element = target && document.contains(target) ? target : document.getElementById("main-content");
            element?.focus();
        };
    }, []);

    // Tab moves inside the tip only: from the last control back to the first, and the other way round.
    const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(tipRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []);
        const first = controls[0];
        const lastControl = controls[controls.length - 1];
        if (!first || !lastControl) return;
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            lastControl.focus();
        } else if (!event.shiftKey && document.activeElement === lastControl) {
            event.preventDefault();
            first.focus();
        }
    };

    if (!step) return null;

    const placement: Placement | null = box ? placeTip(box, tipSize, viewportSize(), step.sides) : null;

    return createPortal(
        <>
            <div className="tour-blocker" aria-hidden="true" />
            {box && <div className="tour-frame" aria-hidden="true" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />}
            {placement && (
                <div
                    ref={tipRef}
                    className="tour-tip"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="tour-title"
                    aria-describedby="tour-text"
                    data-side={placement.side}
                    style={{ top: placement.top, left: placement.left }}
                    onKeyDown={trapTab}
                >
                    <div className="tour-head">
                        <p className="tour-counter" aria-live="polite">
                            Крок {index + 1} з {steps.length}
                        </p>
                        {/* Always visible: the way out is one click away on every step. */}
                        <Button variant="subtle" color="gray" size="xs" onClick={() => finish("skip")}>
                            Пропустити
                        </Button>
                    </div>
                    <h2 id="tour-title" className="tour-title">
                        {step.title}
                    </h2>
                    <p id="tour-text" className="tour-text">
                        {step.text}
                    </p>
                    <div className="tour-foot">
                        <Button variant="default" size="sm" onClick={goPrev} disabled={index === 0}>
                            Назад
                        </Button>
                        <Button ref={primaryRef} size="sm" onClick={last ? () => finish("finish") : goNext}>
                            {last ? "Закінчити" : "Далі"}
                        </Button>
                    </div>
                </div>
            )}
        </>,
        document.body,
    );
}

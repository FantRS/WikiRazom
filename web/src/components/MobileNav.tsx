import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMediaQuery } from "@mantine/hooks";
import { IconFolders, IconHome, IconSearch, IconStar } from "@tabler/icons-react";

/** Phones only. Wider screens keep the header and the sidebar as they are. */
const PHONE_QUERY = "(max-width: 640px)";
/** Scrolling down this far (px) hides the bar; scrolling back up the same distance shows it again. */
const SCROLL_STEP_PX = 24;
/** The on-screen keyboard shrinks the visual viewport by well over this many px. */
const KEYBOARD_MIN_PX = 150;
/** Elements that take typed text; checkboxes, buttons and the like do not open the keyboard. */
const TEXT_FIELD =
    "textarea, select, input:not([type=button]):not([type=checkbox]):not([type=color]):not([type=file]):not([type=radio]):not([type=range]):not([type=reset]):not([type=submit])";

/** Sections of the sidebar panel that the bar opens. Their headings carry these ids in Sidebar.tsx. */
export type PanelSection = "favorites" | "spaces";

const SECTION_HEADING_ID: Record<PanelSection, string> = {
    favorites: "sidebar-favorites",
    spaces: "sidebar-spaces",
};

interface MobileNavProps {
    /** The sidebar panel is open; the bar steps aside for it. */
    panelOpened: boolean;
    onOpenPanel: () => void;
    onClosePanel: () => void;
    onSearch: () => void;
}

/**
 * Bottom navigation for phones: Головна, Пошук, Обране and Простори. The bar steps aside while the keyboard is up, while
 * the page scrolls down, and behind the panel. Editing and open modals hide it through CSS (mobile.css).
 */
export function MobileNav({ panelOpened, onOpenPanel, onClosePanel, onSearch }: MobileNavProps) {
    const phone = useMediaQuery(PHONE_QUERY) ?? false;
    const { pathname } = useLocation();
    // The listeners are only needed on phones: wider screens have no bottom bar to hide.
    const keyboardOpen = useKeyboardOpen(phone);
    const scrolledDown = useScrolledDown(phone);
    const [chosen, setChosen] = useState<PanelSection | null>(null);

    // Forget the choice once the panel closes, so a panel opened from the header burger marks no section as current.
    if (!panelOpened && chosen !== null) setChosen(null);

    if (!phone) return null;

    const hidden = panelOpened || keyboardOpen || scrolledDown;
    const homeCurrent = pathname === "/" && !panelOpened;
    const panelSection = panelOpened ? chosen : null;

    const openSection = (section: PanelSection) => {
        setChosen(section);
        onOpenPanel();
        // The panel's list is already mounted; the scroll runs after the open state has been committed.
        requestAnimationFrame(() => revealInPanel(section));
    };

    return (
        <nav role="navigation" aria-label="Нижня навігація" className={`app-bottom-nav${hidden ? " is-hidden" : ""}`}>
            <Link
                to="/"
                className="app-bottom-nav-item"
                aria-current={homeCurrent ? "page" : undefined}
                onClick={() => {
                    // Same route as now: the panel does not close by itself, so it closes here.
                    if (panelOpened) onClosePanel();
                }}
            >
                <span className="app-bottom-nav-pill" aria-hidden>
                    <IconHome size={22} />
                </span>
                <span className="app-bottom-nav-label">Головна</span>
            </Link>
            <button type="button" className="app-bottom-nav-item" onClick={onSearch} data-tour="nav-search">
                <span className="app-bottom-nav-pill" aria-hidden>
                    <IconSearch size={22} />
                </span>
                <span className="app-bottom-nav-label">Пошук</span>
            </button>
            <button
                type="button"
                className="app-bottom-nav-item"
                aria-current={panelSection === "favorites" ? "true" : undefined}
                onClick={() => openSection("favorites")}
                data-tour="nav-favorites"
            >
                <span className="app-bottom-nav-pill" aria-hidden>
                    <IconStar size={22} />
                </span>
                <span className="app-bottom-nav-label">Обране</span>
            </button>
            <button
                type="button"
                className="app-bottom-nav-item"
                aria-current={panelSection === "spaces" ? "true" : undefined}
                onClick={() => openSection("spaces")}
                data-tour="nav-spaces"
            >
                <span className="app-bottom-nav-pill" aria-hidden>
                    <IconFolders size={22} />
                </span>
                <span className="app-bottom-nav-label">Простори</span>
            </button>
        </nav>
    );
}

/** Scrolls the panel's own list so the section heading sits near its top. The page behind the panel does not move. */
function revealInPanel(section: PanelSection): void {
    const viewport = document.querySelector<HTMLElement>(".app-navbar [data-scrollarea-viewport]");
    if (!viewport) return;
    const heading = document.getElementById(SECTION_HEADING_ID[section]);
    if (!heading) {
        // "Обране" is hidden when empty; the top of the list is the closest thing to it.
        viewport.scrollTop = 0;
        return;
    }
    viewport.scrollTop += heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 8;
}

function isTextField(element: Element | null): boolean {
    if (!(element instanceof HTMLElement)) return false;
    return element.isContentEditable || element.matches(TEXT_FIELD);
}

/**
 * True while a text field has focus, or while the visual viewport is much shorter than its unobstructed height, which is
 * what the on-screen keyboard does. The layout viewport may shrink too (index.html sets interactive-widget=resizes-content),
 * so the unobstructed height is remembered rather than read from window.innerHeight.
 */
function useKeyboardOpen(enabled: boolean): boolean {
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (!enabled) {
            setOpen(false);
            return;
        }
        const viewport = window.visualViewport;
        const viewportHeight = () => viewport?.height ?? window.innerHeight;
        let baseline = viewportHeight();
        let width = window.innerWidth;

        const update = () => {
            // A rotation changes the unobstructed height, so the baseline starts over.
            if (window.innerWidth !== width) {
                width = window.innerWidth;
                baseline = viewportHeight();
            }
            const height = viewportHeight();
            const focused = isTextField(document.activeElement);
            if (!focused && height > baseline) baseline = height;
            setOpen(focused || height < baseline - KEYBOARD_MIN_PX);
        };
        // Focus moves after focusout; reading it in the same event would still see the old element.
        const onFocusOut = () => requestAnimationFrame(update);

        update();
        window.addEventListener("resize", update);
        viewport?.addEventListener("resize", update);
        document.addEventListener("focusin", update);
        document.addEventListener("focusout", onFocusOut);
        return () => {
            window.removeEventListener("resize", update);
            viewport?.removeEventListener("resize", update);
            document.removeEventListener("focusin", update);
            document.removeEventListener("focusout", onFocusOut);
        };
    }, [enabled]);

    return open;
}

/** True after the page has scrolled down SCROLL_STEP_PX, false again once it has scrolled back up as far. */
function useScrolledDown(enabled: boolean): boolean {
    const [hidden, setHidden] = useState(false);

    useEffect(() => {
        if (!enabled) {
            setHidden(false);
            return;
        }
        let last = window.scrollY;
        // Distance covered in the current direction. It restarts when the direction flips, so small jitter never hides the bar.
        let travel = 0;

        const onScroll = () => {
            const y = window.scrollY;
            const step = y - last;
            last = y;
            if (y <= 0) {
                travel = 0;
                setHidden(false);
                return;
            }
            if (step === 0) return;
            if (Math.sign(step) !== Math.sign(travel)) travel = 0;
            travel += step;
            if (travel >= SCROLL_STEP_PX) setHidden(true);
            else if (travel <= -SCROLL_STEP_PX) setHidden(false);
        };

        window.addEventListener("scroll", onScroll, { passive: true });
        return () => window.removeEventListener("scroll", onScroll);
    }, [enabled]);

    return hidden;
}

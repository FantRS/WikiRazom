/*
 * Google links in read mode. A link to a Google Docs, Sheets, Slides, Forms or Drive file gets a card in its block: the
 * product's mark, the kind of file, the link's text and "Відкрити в Google". "Вбудувати перегляд" shows the file in a
 * sandboxed frame, loaded when asked. A link that is the whole text of its block is hidden behind its card; a link inside
 * a sentence stays and the card follows it. The document itself is not changed.
 * Only with google.enabled: the frame addresses are allowed by the page's CSP only then.
 */
import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@mantine/core";
import { IconEye, IconEyeOff, IconExternalLink } from "@tabler/icons-react";
import { useGoogleConfig } from "../../google/config";
import { GoogleProductIcon } from "../../google/icons";
import { parseGoogleLink, type GoogleLinkInfo } from "../../google/links";
import "../../styles/google.css";

interface GoogleCard {
    key: number;
    host: HTMLElement;
    anchor: HTMLAnchorElement;
    info: GoogleLinkInfo;
    text: string;
}

/** Class of the link that the card replaces: hidden with CSS, kept in the document. */
const HIDDEN_LINK = "google-link-hidden";
/** Class of the element the cards are rendered into. Links inside it are the card's own. */
const CARD_HOST = "google-card-host";

export function GoogleLinkCards({ rootRef, enabled }: { rootRef: RefObject<HTMLDivElement | null>; enabled: boolean }) {
    const config = useGoogleConfig();
    const active = enabled && config.enabled;
    const [cards, setCards] = useState<GoogleCard[]>([]);

    useEffect(() => {
        const root = rootRef.current;
        if (!active || !root) return;

        const byLink = new Map<HTMLAnchorElement, GoogleCard>();
        let nextKey = 0;
        let frame = 0;

        const scan = () => {
            frame = 0;
            let changed = false;
            const present = new Set<HTMLAnchorElement>();

            for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
                if (anchor.closest(`.${CARD_HOST}`)) continue;
                const info = parseGoogleLink(anchor.getAttribute("href"));
                if (!info) continue;
                present.add(anchor);
                if (byLink.has(anchor)) continue;

                const block = anchor.closest(".bn-block-content") ?? anchor.parentElement;
                if (!block) continue;
                const text = (anchor.textContent ?? "").trim();
                // Measured before the card goes into the block: the card's own text must not count as sentence text.
                if ((block.textContent ?? "").trim() === text) anchor.classList.add(HIDDEN_LINK);

                const host = document.createElement("div");
                host.className = CARD_HOST;
                block.appendChild(host);
                byLink.set(anchor, { key: ++nextKey, host, anchor, info, text });
                changed = true;
            }

            // Links that the editor re-rendered or dropped take their cards with them.
            for (const [anchor, card] of byLink) {
                if (present.has(anchor) && anchor.isConnected) continue;
                card.host.remove();
                anchor.classList.remove(HIDDEN_LINK);
                byLink.delete(anchor);
                changed = true;
            }

            if (changed) setCards(Array.from(byLink.values()));
        };

        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(scan);
        };
        const observer = new MutationObserver(schedule);
        observer.observe(root, { childList: true, subtree: true });
        scan();

        return () => {
            observer.disconnect();
            if (frame) cancelAnimationFrame(frame);
            for (const card of byLink.values()) {
                card.host.remove();
                card.anchor.classList.remove(HIDDEN_LINK);
            }
            setCards([]);
        };
    }, [rootRef, active]);

    if (!active) return null;

    return (
        <>
            {cards.map((card) =>
                createPortal(<GoogleLinkCardView info={card.info} text={card.text} />, card.host, `google-card-${card.key}`),
            )}
        </>
    );
}

function GoogleLinkCardView({ info, text }: { info: GoogleLinkInfo; text: string }) {
    const [embedded, setEmbedded] = useState(false);
    // The link's text is the name of the file; a bare address is not, so the kind stands in for it.
    const title = text && !/^https?:\/\//i.test(text) ? text : info.label;

    return (
        <div className="google-card" contentEditable={false}>
            <div className="google-card-head">
                <span className="google-card-icon" aria-hidden="true">
                    <GoogleProductIcon kind={info.kind} size={22} />
                </span>
                <div className="google-card-text">
                    <div className="google-card-kind">{info.label}</div>
                    <div className="google-card-title" title={title}>
                        {title}
                    </div>
                </div>
                <div className="google-card-actions">
                    {info.previewUrl && (
                        <Button
                            variant="default"
                            size="xs"
                            aria-pressed={embedded}
                            leftSection={embedded ? <IconEyeOff size={14} stroke={1.7} /> : <IconEye size={14} stroke={1.7} />}
                            onClick={() => setEmbedded((value) => !value)}
                        >
                            {embedded ? "Сховати перегляд" : "Вбудувати перегляд"}
                        </Button>
                    )}
                    <Button
                        component="a"
                        href={info.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="default"
                        size="xs"
                        rightSection={<IconExternalLink size={14} stroke={1.7} />}
                    >
                        Відкрити в Google
                    </Button>
                </div>
            </div>
            {embedded && info.previewUrl && (
                <div className="google-embed">
                    <iframe
                        className="google-embed-frame"
                        src={info.previewUrl}
                        title={`Перегляд: ${title}`}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        sandbox="allow-scripts allow-same-origin allow-popups"
                    />
                </div>
            )}
        </div>
    );
}

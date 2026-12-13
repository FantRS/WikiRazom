import { useEffect, useRef } from "react";
import { Button, Modal } from "@mantine/core";
import { SLIDES } from "./slides";
import { SlideArt } from "./slideArt";

interface SlidesDialogProps {
    opened: boolean;
    index: number;
    onIndexChange: (index: number) => void;
    /** Esc, the close button and "Пропустити": the person does not want the tour now. */
    onSkip: () => void;
    /** "Закінчити" on the last slide. */
    onFinish: () => void;
    /** "Показати інтерфейс" on the last slide: the spotlight tour starts over the real screen. */
    onShowInterface: () => void;
}

/** Arrow keys do not move the slides while the person types in a field. */
function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.matches("input, textarea, select");
}

/** The six slides of the first-login dialog: art, title, two short paragraphs and the step controls. */
export function SlidesDialog({ opened, index, onIndexChange, onSkip, onFinish, onShowInterface }: SlidesDialogProps) {
    const total = SLIDES.length;
    const slide = SLIDES[index] ?? SLIDES[0];
    const last = index === total - 1;
    const primaryRef = useRef<HTMLButtonElement | null>(null);
    const movedRef = useRef(false);

    // Arrow keys step through the slides. Esc is Mantine's own: it closes the modal, which counts as "skipped".
    useEffect(() => {
        if (!opened) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || isTypingTarget(event.target)) return;
            if (event.key === "ArrowRight") {
                event.preventDefault();
                onIndexChange(Math.min(index + 1, total - 1));
            } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                onIndexChange(Math.max(index - 1, 0));
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [opened, index, total, onIndexChange]);

    // The button that moves the story on is replaced on the last slide, so focus follows it to the new one.
    useEffect(() => {
        if (!movedRef.current) {
            movedRef.current = true;
            return;
        }
        primaryRef.current?.focus();
    }, [index]);

    return (
        <Modal
            opened={opened}
            onClose={onSkip}
            title={slide.title}
            centered
            size={520}
            closeButtonProps={{ "aria-label": "Закрити" }}
            classNames={{ content: "onb-modal" }}
        >
            <div className="onb">
                <div className="onb-art">
                    <SlideArt art={slide.art} size={200} />
                </div>
                <div className="onb-slide" key={index}>
                    {slide.text.map((paragraph) => (
                        <p key={paragraph} className="onb-text">
                            {paragraph}
                        </p>
                    ))}
                </div>

                <div className="onb-progress">
                    <p className="onb-counter" aria-live="polite">
                        Крок {index + 1} з {total}
                    </p>
                    <div className="onb-dots" role="group" aria-label="Слайди">
                        {SLIDES.map((item, dot) => (
                            <button
                                key={item.art}
                                type="button"
                                className="onb-dot"
                                aria-label={`Слайд ${dot + 1}: ${item.title}`}
                                aria-current={dot === index ? "step" : undefined}
                                onClick={() => onIndexChange(dot)}
                            />
                        ))}
                    </div>
                </div>

                <div className="onb-foot">
                    <Button variant="subtle" color="gray" onClick={onSkip}>
                        Пропустити
                    </Button>
                    <div className="onb-nav">
                        <Button variant="default" onClick={() => onIndexChange(index - 1)} disabled={index === 0}>
                            Назад
                        </Button>
                        {last ? (
                            <>
                                <Button variant="default" className="onb-alt-btn" onClick={onShowInterface}>
                                    Показати інтерфейс
                                </Button>
                                <Button ref={primaryRef} onClick={onFinish}>
                                    Закінчити
                                </Button>
                            </>
                        ) : (
                            <Button ref={primaryRef} onClick={() => onIndexChange(index + 1)}>
                                Далі
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </Modal>
    );
}

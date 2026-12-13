import { READING_FONT_SCALES, useReadingFontSize } from "../../hooks/useReadingFontSize";

/**
 * Article text size: a smaller and a larger "A" around the current percentage. A click on the percentage goes back to
 * 100 %. Shown in the "Ще" menu on phones; the size applies to the article body only, never to the interface.
 */
export function FontSizeControl() {
    const { scale, setScale } = useReadingFontSize();
    const index = READING_FONT_SCALES.indexOf(scale);
    const percent = Math.round(scale * 100);
    const smaller = READING_FONT_SCALES[Math.max(index - 1, 0)];
    const larger = READING_FONT_SCALES[Math.min(index + 1, READING_FONT_SCALES.length - 1)];

    return (
        <div className="font-size-control" role="group" aria-label="Розмір тексту статті">
            <button type="button" className="font-size-step" aria-label="Менший текст" disabled={index === 0} onClick={() => setScale(smaller)}>
                <span className="font-size-glyph is-small" aria-hidden>
                    A
                </span>
            </button>
            <button type="button" className="font-size-value" aria-label={`Скинути розмір тексту, зараз ${percent} %`} onClick={() => setScale(1)}>
                {percent}&nbsp;%
            </button>
            <button
                type="button"
                className="font-size-step"
                aria-label="Більший текст"
                disabled={index === READING_FONT_SCALES.length - 1}
                onClick={() => setScale(larger)}
            >
                <span className="font-size-glyph is-large" aria-hidden>
                    A
                </span>
            </button>
        </div>
    );
}

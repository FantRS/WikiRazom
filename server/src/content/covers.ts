/**
 * Cover presets of pages and spaces, and the checks for a page icon and a cover. Only these keys are stored and accepted:
 * a cover is a CSS picture chosen from the list, never a URL or an upload. web/src/covers.ts lists the same keys in the
 * same order, and a test keeps them equal.
 */
import { badRequest } from "../types.js";

export const COVER_PRESETS = ["iris", "dusk", "ocean", "mint", "sunset", "rose", "graphite", "sand", "aurora", "grid", "dots", "waves"] as const;

export type CoverKey = (typeof COVER_PRESETS)[number];

export const isCoverKey = (v: unknown): v is CoverKey => typeof v === "string" && (COVER_PRESETS as readonly string[]).includes(v);

/** Longest page icon in UTF-8 bytes: one plain emoji fits; a family sequence or a long flag does not. */
const MAX_ICON_BYTES = 16;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/**
 * Recommended emoji sequences (a fully qualified emoji, a flag, a keycap or a ZWJ sequence). A symbol that is also text,
 * such as "©" or "™", matches only with its emoji selector, so the bare symbol is refused. The string form keeps the v
 * flag out of the TypeScript target.
 */
const RGI_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/**
 * A page icon: exactly one emoji (one grapheme cluster that is a recommended emoji sequence, at most MAX_ICON_BYTES in UTF-8), or '' for none.
 * Text, markup and several emoji are refused, so an icon can never carry anything but a picture.
 */
export function checkIcon(v: unknown): string {
    if (v === "") return "";
    if (typeof v !== "string") throw badRequest("Іконка має бути одним емодзі або порожнім рядком");
    const graphemes = [...GRAPHEMES.segment(v)].map((part) => part.segment);
    const one = graphemes.length === 1 ? graphemes[0] : "";
    if (!RGI_EMOJI.test(one) || new TextEncoder().encode(one).length > MAX_ICON_BYTES) {
        throw badRequest("Іконка має бути одним емодзі (до 16 байтів) або порожнім рядком");
    }
    return one;
}

/** A page or space cover: a preset key from COVER_PRESETS, or '' for none. */
export function checkCover(v: unknown): string {
    if (v === "") return "";
    if (!isCoverKey(v)) throw badRequest(`Обкладинка має бути одним ключем: ${COVER_PRESETS.join(", ")}, або порожнім рядком`);
    return v;
}

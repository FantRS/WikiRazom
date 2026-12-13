import { COVER_LABELS, coverClass, isCoverKey } from "../covers";

/**
 * A space's cover as a 120 to 128 px banner, painted by the same preset classes as a page cover. Renders nothing when the
 * space has no cover (or a key this client does not know), so the caller decides what goes in its place.
 */
export function SpaceCover({ cover }: { cover: string | undefined }) {
    if (!isCoverKey(cover)) return null;
    return <div className={`space-cover ${coverClass(cover)}`} role="img" aria-label={`Обкладинка простору: ${COVER_LABELS[cover]}`} />;
}

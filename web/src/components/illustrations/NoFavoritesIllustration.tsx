import { Dot, Ground, IllustrationFrame, Sparkle, starPath, type IllustrationProps } from "./shared";

const SLOT_STAR = starPath(70, 70, 14, 6);
const FLOATING_STAR = starPath(120, 28, 13, 5.6);

/** No favourites: an empty star slot on a card and a star floating above it, the one bright element. */
export function NoFavoritesIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={34} y={36} width={72} height={58} rx={12} />
            <path className="ill-stroke" d="M48 50H80M48 58H66" />
            <path className="ill-stroke is-dashed" d={SLOT_STAR} />
            <path className="ill-accent-solid" d={FLOATING_STAR} />
            <Sparkle x={144} y={66} r={4} delay={0.8} />
            <Sparkle x={20} y={48} r={3} delay={2} />
            <Dot x={26} y={84} />
        </IllustrationFrame>
    );
}

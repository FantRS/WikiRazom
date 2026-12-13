import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** Search with nothing found: a list card and a magnifier whose lens holds a minus sign. */
export function NoResultsIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={26} y={26} width={82} height={68} rx={12} />
            <circle className="ill-dot" cx={38} cy={40} r={2.5} />
            <circle className="ill-dot" cx={38} cy={54} r={2.5} />
            <circle className="ill-dot" cx={38} cy={68} r={2.5} />
            <path className="ill-stroke" d="M48 40H92M48 54H84M48 68H76" />
            <circle className="ill-lens" cx={108} cy={72} r={19} />
            <path className="ill-handle" d="M122 86L138 102" />
            <path className="ill-accent-stroke" d="M98 72H118" />
            <Sparkle x={146} y={34} r={4} delay={0.4} />
            <Sparkle x={18} y={100} r={3} delay={2.2} />
            <Dot x={144} y={54} />
        </IllustrationFrame>
    );
}

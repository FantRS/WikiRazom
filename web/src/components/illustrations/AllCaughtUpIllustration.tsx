import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** Nothing overdue: a stack of sheets with an accent check badge, the calm "all done" mark. */
export function AllCaughtUpIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-well" x={40} y={22} width={64} height={74} rx={12} transform="rotate(-7 72 59)" />
            <rect className="ill-paper" x={54} y={20} width={64} height={76} rx={12} />
            <path className="ill-stroke" d="M68 40H104M68 52H96M68 64H100" />
            <circle className="ill-accent-solid" cx={116} cy={82} r={18} />
            <path className="ill-ink-stroke" d="M108 82L114 88L125 76" />
            <Sparkle x={22} y={36} r={4} delay={0.2} />
            <Sparkle x={142} y={30} r={3} delay={1.2} />
            <Dot x={22} y={80} />
        </IllustrationFrame>
    );
}

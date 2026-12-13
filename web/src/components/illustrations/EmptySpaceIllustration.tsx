import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** Empty space: a folder with a dashed slot for the first page and an accent plus on its corner. */
export function EmptySpaceIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-well" x={30} y={44} width={100} height={56} rx={12} />
            <rect className="ill-well" x={30} y={34} width={40} height={18} rx={7} />
            <rect className="ill-ghost" x={52} y={62} width={56} height={28} rx={6} />
            <circle className="ill-accent-solid" cx={122} cy={40} r={13} />
            <path className="ill-ink-stroke" d="M122 34V46M116 40H128" />
            <Sparkle x={20} y={28} r={3} delay={1} />
            <Sparkle x={144} y={84} r={4} delay={2.4} />
            <Dot x={140} y={62} />
        </IllustrationFrame>
    );
}

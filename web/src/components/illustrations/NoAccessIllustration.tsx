import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** No access: a padlock in front of a sheet, the accent on the lock body. */
export function NoAccessIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={30} y={26} width={56} height={68} rx={10} />
            <path className="ill-stroke" d="M42 44H66M42 54H60M42 64H64" />
            <path className="ill-shackle" d="M72 58V46A16 16 0 0 1 104 46V58" />
            <rect className="ill-accent-solid" x={62} y={56} width={52} height={40} rx={10} />
            <circle className="ill-ink" cx={88} cy={72} r={5} />
            <rect className="ill-ink" x={86} y={76} width={4} height={9} rx={2} />
            <Sparkle x={140} y={30} r={4} delay={0.9} />
            <Sparkle x={22} y={96} r={3} delay={2.6} />
            <Dot x={144} y={72} />
        </IllustrationFrame>
    );
}

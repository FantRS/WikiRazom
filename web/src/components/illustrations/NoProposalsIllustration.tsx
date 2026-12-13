import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** No proposals: the page's main line of revisions, and a dashed branch that ends in an accent node for the proposal. */
export function NoProposalsIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <path className="ill-stroke" d="M52 42V78" />
            <circle className="ill-paper" cx={52} cy={34} r={8} />
            <circle className="ill-paper" cx={52} cy={86} r={8} />
            <path className="ill-stroke is-dashed" d="M60 86C86 86 108 84 108 65" />
            <circle className="ill-accent-solid" cx={108} cy={54} r={11} />
            <path className="ill-ink-stroke" d="M108 49V59M103 54H113" />
            <Sparkle x={24} y={60} r={3} delay={0.6} />
            <Sparkle x={140} y={26} r={4} delay={1.8} />
            <Dot x={146} y={80} />
        </IllustrationFrame>
    );
}

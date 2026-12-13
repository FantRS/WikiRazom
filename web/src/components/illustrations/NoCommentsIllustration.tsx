import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** No comments: two speech bubbles, the front one in the accent colour with its three dots. */
export function NoCommentsIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <path className="ill-paper" d="M42 26H80A14 14 0 0 1 94 40V52A14 14 0 0 1 80 66H56L42 78V66A14 14 0 0 1 28 52V40A14 14 0 0 1 42 26Z" />
            <path className="ill-stroke" d="M40 38H80M40 48H64" />
            <path className="ill-accent-solid" d="M76 50H118A14 14 0 0 1 132 64V80A14 14 0 0 1 118 94H90L82 106V94H76A14 14 0 0 1 62 80V64A14 14 0 0 1 76 50Z" />
            <circle className="ill-ink" cx={85} cy={72} r={3} />
            <circle className="ill-ink" cx={97} cy={72} r={3} />
            <circle className="ill-ink" cx={109} cy={72} r={3} />
            <Sparkle x={142} y={28} r={4} delay={1} />
            <Dot x={18} y={84} />
        </IllustrationFrame>
    );
}

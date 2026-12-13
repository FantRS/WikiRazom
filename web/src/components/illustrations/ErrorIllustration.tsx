import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** Something broke: a sheet with a crack and a rounded warning triangle in the accent colour. */
export function ErrorIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={40} y={20} width={68} height={78} rx={12} />
            <path className="ill-stroke" d="M50 36H82M50 48H70" />
            <path className="ill-stroke" d="M84 20L76 38L88 50L78 66L86 82" />
            <path className="ill-accent-solid" d="M112 56L130 90H94Z" />
            <path className="ill-ink-stroke" d="M112 68V78" />
            <circle className="ill-ink" cx={112} cy={84} r={2} />
            <Sparkle x={24} y={30} r={3} delay={0.5} />
            <Sparkle x={146} y={40} r={4} delay={1.8} />
            <Dot x={22} y={70} />
        </IllustrationFrame>
    );
}

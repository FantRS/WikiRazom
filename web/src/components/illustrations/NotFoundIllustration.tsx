import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** 404: a page that has gone missing (dashed outline) and a magnifier looking for it. */
export function NotFoundIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-ghost" x={44} y={22} width={60} height={74} rx={10} />
            <path className="ill-stroke" d="M56 44H80M56 54H72M56 64H78" />
            <circle className="ill-lens" cx={102} cy={76} r={18} />
            <path className="ill-handle" d="M115 89L129 103" />
            <path className="ill-accent-stroke" d="M96 70a5 5 0 1 1 5 5v4" />
            <circle className="ill-accent-solid" cx={101} cy={87} r={1.8} />
            <Sparkle x={30} y={36} r={4} delay={0} />
            <Sparkle x={136} y={30} r={3} delay={1.4} />
            <Dot x={142} y={64} />
        </IllustrationFrame>
    );
}

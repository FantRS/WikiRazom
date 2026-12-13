import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "./shared";

/** First launch and an empty wiki: an open book with a ribbon, the place where the first page goes. */
export function WelcomeIllustration(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <path className="ill-paper" d="M80 44C68 37 52 36 34 40V92C52 88 68 88 80 96C92 88 108 88 126 92V40C108 36 92 37 80 44Z" />
            <path className="ill-stroke" d="M80 44V96" />
            <path className="ill-stroke" d="M46 54H66M46 63H66M46 72H60" />
            <path className="ill-stroke" d="M94 54H114M94 63H114M94 72H106" />
            <path className="ill-accent-solid" d="M88 92V108L92 104L96 108V92Z" />
            <Sparkle x={24} y={26} r={5} delay={0} />
            <Sparkle x={136} y={22} r={4} delay={1.6} />
            <Dot x={144} y={58} />
            <Dot x={18} y={70} />
        </IllustrationFrame>
    );
}

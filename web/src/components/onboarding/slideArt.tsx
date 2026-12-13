import type { ComponentType } from "react";
import { WelcomeIllustration } from "../illustrations/WelcomeIllustration";
import { Dot, Ground, IllustrationFrame, Sparkle, type IllustrationProps } from "../illustrations/shared";
import type { SlideArtKey } from "./slides";

// Art of the onboarding slides. Same canvas, outlines and tokens as the empty-state illustrations (illustrations/), so the
// slides look like the rest of the app. Each one shows the thing its slide describes.

/** A folder with a page tree: the open page is the accent one. */
function SpacesArt(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-well" x={22} y={38} width={116} height={60} rx={12} />
            <rect className="ill-well" x={22} y={30} width={46} height={16} rx={7} />
            <path className="ill-stroke" d="M38 52V88M38 60H50M38 80H50" />
            <rect className="ill-paper" x={50} y={53} width={74} height={14} rx={5} />
            <path className="ill-stroke" d="M58 60H106" />
            <rect className="ill-lens" x={50} y={71} width={74} height={18} rx={5} />
            <path className="ill-accent-stroke" d="M58 80H100" />
            <Sparkle x={140} y={26} r={4} delay={0.6} />
            <Dot x={146} y={62} />
        </IllustrationFrame>
    );
}

/** A search field with a caret, and a result list whose first row is selected. */
function SearchArt(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={20} y={24} width={120} height={34} rx={12} />
            <circle className="ill-stroke" cx={36} cy={41} r={6} />
            <path className="ill-stroke" d="M41 46L45 50" />
            <path className="ill-stroke" d="M54 41H92" />
            <path className="ill-accent-stroke" d="M96 35V47" />
            <rect className="ill-paper" x={20} y={64} width={120} height={38} rx={10} />
            <rect className="ob-highlight" x={26} y={69} width={108} height={12} rx={4} />
            <path className="ill-stroke" d="M32 75H70" />
            <path className="ill-stroke" d="M32 90H82" />
            <Sparkle x={14} y={18} r={3} delay={1.4} />
            <Dot x={146} y={50} />
        </IllustrationFrame>
    );
}

/** A page with one changed line, a dashed branch to a proposal, and the accent node of the proposal. */
function EditArt(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={20} y={26} width={66} height={72} rx={10} />
            <path className="ill-stroke" d="M32 42H74M32 52H68" />
            <path className="ill-accent-stroke" d="M32 66H74" />
            <path className="ill-stroke" d="M32 80H60" />
            <path className="ill-stroke is-dashed" d="M92 62H104" />
            <path className="ill-stroke" d="M100 56L106 62L100 68" />
            <circle className="ill-accent-solid" cx={130} cy={62} r={14} />
            <path className="ill-ink-stroke" d="M123 62L128 67L137 57" />
            <Sparkle x={144} y={26} r={4} delay={0.4} />
            <Dot x={16} y={100} />
        </IllustrationFrame>
    );
}

/** A page with a highlighted phrase, and a comment bubble with three dots pointing at it. */
function CommentsArt(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <rect className="ill-paper" x={20} y={28} width={84} height={68} rx={12} />
            <rect className="ob-highlight" x={30} y={57} width={60} height={10} rx={3} />
            <path className="ill-stroke" d="M32 42H92M32 52H84M32 62H92M32 72H70" />
            <rect className="ill-accent-solid" x={90} y={50} width={52} height={30} rx={10} />
            <path className="ill-accent-solid" d="M104 80L100 90L114 80Z" />
            <circle className="ill-ink" cx={106} cy={65} r={3} />
            <circle className="ill-ink" cx={116} cy={65} r={3} />
            <circle className="ill-ink" cx={126} cy={65} r={3} />
            <Sparkle x={144} y={30} r={4} delay={1.2} />
        </IllustrationFrame>
    );
}

/** An agent as the app draws it (a rounded square with a robot face), a dashed link, and a phone with the bottom bar. */
function AgentsArt(props: IllustrationProps) {
    return (
        <IllustrationFrame {...props}>
            <Ground />
            <path className="ill-stroke" d="M51 40V31" />
            <circle className="ill-accent-solid" cx={51} cy={27} r={4} />
            <rect className="ill-accent-solid" x={24} y={40} width={54} height={50} rx={14} />
            <circle className="ill-ink" cx={41} cy={60} r={4.5} />
            <circle className="ill-ink" cx={61} cy={60} r={4.5} />
            <path className="ill-ink-stroke" d="M42 76H60" />
            <path className="ill-stroke is-dashed" d="M82 66H104" />
            <rect className="ill-paper" x={106} y={20} width={38} height={80} rx={9} />
            <path className="ill-stroke" d="M114 36H136M114 46H136" />
            <circle className="ill-dot" cx={116} cy={91} r={2} />
            <circle className="ill-accent-solid" cx={125} cy={91} r={2.6} />
            <circle className="ill-dot" cx={134} cy={91} r={2} />
            <Sparkle x={14} y={26} r={3} delay={2} />
        </IllustrationFrame>
    );
}

const ART: Record<SlideArtKey, ComponentType<IllustrationProps>> = {
    welcome: WelcomeIllustration,
    spaces: SpacesArt,
    search: SearchArt,
    edit: EditArt,
    comments: CommentsArt,
    agents: AgentsArt,
};

/** The art of one slide. Decorative: the slide text beside it carries the meaning. */
export function SlideArt({ art, size = 160, className }: { art: SlideArtKey; size?: number; className?: string }) {
    const Art = ART[art];
    return <Art size={size} className={className} />;
}

import { Button } from "@mantine/core";
import { IconExternalLink, IconSchema } from "@tabler/icons-react";
import type { DiagramDto } from "../api";

interface DiagramEmbedCardProps {
    /** Studio address from the link, e.g. /studio/#p-<id>. */
    href: string;
    /** Text of the link; used as the name when the diagram is not in the space's list. */
    linkText: string;
    diagram: DiagramDto | undefined;
}

/** How a link to a studio diagram looks in the read-only page: a card instead of a plain link. */
export function DiagramEmbedCard({ href, linkText, diagram }: DiagramEmbedCardProps) {
    const name = diagram?.name ?? (linkText.replace(/^Схема:\s*/, "").trim() || "Схема");
    const description = diagram?.desc ? diagram.desc : "Схема у Студії схем";

    return (
        <div className="card-interactive diagram-card studio-embed-card" contentEditable={false}>
            <span className="diagram-card-icon" aria-hidden>
                <IconSchema size={20} stroke={1.7} />
            </span>
            <div className="diagram-card-text">
                <div className="diagram-card-title" title={name}>
                    {name}
                </div>
                <div className="diagram-card-desc">{description}</div>
            </div>
            <Button
                component="a"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                variant="default"
                size="xs"
                className="diagram-card-action"
                rightSection={<IconExternalLink size={14} />}
            >
                Відкрити схему
            </Button>
        </div>
    );
}

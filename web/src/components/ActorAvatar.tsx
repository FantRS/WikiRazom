import type { ReactNode } from "react";
import { Tooltip } from "@mantine/core";
import { IconRobot, IconUser } from "@tabler/icons-react";

export type ActorAvatarSize = "xs" | "sm" | "md" | "lg";

export interface ActorAvatarActor {
    id?: string | null;
    name: string;
    type: "user" | "agent";
}

interface ActorAvatarProps {
    actor: ActorAvatarActor | null;
    size?: ActorAvatarSize;
    /** Hover text. Defaults to the name; null turns the tooltip off (use it when the name is printed next to the avatar). */
    tooltip?: string | null;
}

/** Icon size per avatar size, so the robot and the user glyph stay legible from 16 to 36 px. */
const ICON_PX: Record<ActorAvatarSize, number> = { xs: 11, sm: 13, md: 16, lg: 20 };

/** Agents get one of eight curated tones; people one of six soft ones. Tones live in styles/agents.css. */
const AGENT_TONES = 8;
const PERSON_TONES = 6;

/**
 * FNV-1a hash mapped to [0, count). The same key gives the same tone in every browser and session. Callers key by id,
 * so an agent keeps its colour when it is renamed.
 */
export function toneIndex(key: string, count: number): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i += 1) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) % count;
}

/** Initials from the first letters of the first two words: "Артем Коваль" gives "АК". */
export function actorInitials(name: string): string {
    return name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join("");
}

/**
 * Who acted, at a glance. A person is a circle with initials; an agent is a rounded square with a robot icon.
 * The shape is the main difference, so the two read apart even in a dense list.
 */
export function ActorAvatar({ actor, size = "sm", tooltip }: ActorAvatarProps) {
    const label = tooltip === undefined ? (actor?.name ?? "") : (tooltip ?? "");
    const key = actor ? actor.id || actor.name : "";
    const iconPx = ICON_PX[size];

    let className = `actor-avatar actor-avatar-${size}`;
    let content: ReactNode;
    if (!actor) {
        className += " actor-avatar-user actor-avatar-empty";
        content = <IconUser size={iconPx} stroke={1.8} />;
    } else if (actor.type === "agent") {
        className += ` actor-avatar-agent agent-tone-${toneIndex(key, AGENT_TONES) + 1}`;
        content = <IconRobot size={iconPx} stroke={1.8} />;
    } else {
        className += ` actor-avatar-user person-tone-${toneIndex(key, PERSON_TONES) + 1}`;
        content = actorInitials(actor.name) || <IconUser size={iconPx} stroke={1.8} />;
    }

    // With a label the avatar stands alone and must be announced; without one the name next to it already says it.
    const avatar = (
        <span
            className={className}
            role={label ? "img" : undefined}
            aria-label={label || undefined}
            aria-hidden={label ? undefined : true}
        >
            {content}
        </span>
    );
    return label ? (
        <Tooltip label={label} withArrow openDelay={250}>
            {avatar}
        </Tooltip>
    ) : (
        avatar
    );
}

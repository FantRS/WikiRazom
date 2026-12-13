import { Badge, Group, Text, Tooltip } from "@mantine/core";
import { IconRobot } from "@tabler/icons-react";
import type { ActorRef, PageDto } from "../api";
import { getFreshness, type FreshnessInput } from "../freshness";
import { ActorAvatar } from "./ActorAvatar";

/**
 * Author/owner name with their avatar in front. Agents also get a small "агент" badge next to the name.
 * Pass avatar={false} where the avatar is already shown elsewhere in the same row.
 */
export function ActorName({
    actor,
    size = "sm",
    avatar = true,
}: {
    actor: (Pick<ActorRef, "type" | "name"> & { id?: string | null }) | null;
    size?: "xs" | "sm" | "md";
    avatar?: boolean;
}) {
    if (!actor) {
        return (
            <Text size={size} c="var(--app-text-faint)" component="span">
                Не призначено
            </Text>
        );
    }
    return (
        <Group gap={6} wrap="nowrap" component="span" display="inline-flex" style={{ minWidth: 0, maxWidth: "100%" }}>
            {/* The name is printed right here, so the avatar needs no tooltip of its own. */}
            {avatar && <ActorAvatar actor={actor} size={size} tooltip={null} />}
            <Text size={size} component="span" c="var(--app-text)" truncate style={{ minWidth: 0 }}>
                {actor.name}
            </Text>
            {actor.type === "agent" && <AgentBadge />}
        </Group>
    );
}

export function AgentBadge() {
    return (
        <Badge size="sm" variant="outline" color="gray" leftSection={<IconRobot size={11} />}>
            агент
        </Badge>
    );
}

export function StatusBadge({ status }: { status: PageDto["status"] }) {
    return status === "published" ? (
        <Badge size="sm" variant="light" color="green">
            Опубліковано
        </Badge>
    ) : (
        <Badge size="sm" variant="light" color="gray">
            Чернетка
        </Badge>
    );
}

/** Freshness of a page; renders nothing when the page has no review interval. Logic lives in freshness.ts. */
export function FreshnessBadge({ page }: { page: FreshnessInput }) {
    const fresh = getFreshness(page);
    if (!fresh) return null;
    const badge = (
        <Badge size="sm" variant={fresh.tone === "red" ? "filled" : "light"} color={fresh.tone}>
            {fresh.label}
        </Badge>
    );
    return fresh.tooltip ? (
        <Tooltip label={fresh.tooltip} withArrow>
            {badge}
        </Tooltip>
    ) : (
        badge
    );
}

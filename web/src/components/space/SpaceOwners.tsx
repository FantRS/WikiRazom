import type { PrincipalRefDto } from "../../api";
import { ActorAvatar } from "../ActorAvatar";

/**
 * Who leads the space: a row of overlapping avatars, each with the name as its hover text. Renders nothing when the
 * server sent no owners (older servers, or a space without any), so the header keeps its usual height.
 */
export function SpaceOwners({ owners }: { owners: PrincipalRefDto[] | undefined }) {
    if (!owners || owners.length === 0) return null;
    return (
        <div className="space-owners">
            <span className="space-owners-label">Ведуть простір</span>
            <div className="space-owners-stack">
                {owners.map((owner) => (
                    <span key={`${owner.type}:${owner.id}`} className="space-owner">
                        <ActorAvatar actor={{ id: owner.id, name: owner.name, type: owner.type }} size="md" />
                    </span>
                ))}
            </div>
        </div>
    );
}

import { useEffect, useRef } from "react";
import { ActionIcon, Tooltip } from "@mantine/core";
import { IconStar, IconStarFilled } from "@tabler/icons-react";
import { motion, useAnimationControls, useReducedMotion } from "motion/react";
import { toggleFavorite, useFavorites } from "../discovery";
import { notifyError } from "../notify";
import { EASE, MOTION } from "../motion/tokens";

/** Star toggle for a page. Shared state: every star, the sidebar and the home page update together. */
export function FavoriteButton({ pageId, size = "lg" }: { pageId: string; size?: "md" | "lg" }) {
    const { items } = useFavorites();
    // True while a save is in flight. The button stays enabled so it keeps keyboard focus; presses during a save are ignored.
    const saving = useRef(false);
    const starred = items.some((item) => item.pageId === pageId);
    // The tooltip names the action for sighted users. The accessible name is fixed, and aria-pressed carries the state.
    const label = starred ? "Прибрати з обраного" : "Додати в обране";
    const reduce = useReducedMotion();
    const pop = useAnimationControls();
    const lastStarred = useRef(starred);

    // Adding a favourite pops the star (1 to 1.25 to 1), once the change is saved. Removing one and mounting stay still.
    useEffect(() => {
        if (lastStarred.current === starred) return;
        lastStarred.current = starred;
        if (!starred || reduce) return;
        void pop.start({ scale: [1, 1.25, 1], transition: { duration: MOTION.pop, ease: EASE } });
    }, [starred, reduce, pop]);

    const onClick = async () => {
        if (saving.current) return;
        saving.current = true;
        try {
            await toggleFavorite(pageId);
        } catch (err) {
            notifyError(err, "Не вдалося змінити обране");
        } finally {
            saving.current = false;
        }
    };

    return (
        <Tooltip label={label}>
            <ActionIcon
                size={size}
                aria-label="Обране"
                aria-pressed={starred}
                onClick={() => void onClick()}
                className={starred ? "favorite-button is-starred" : "favorite-button"}
            >
                <motion.span animate={pop} style={{ display: "inline-flex" }}>
                    {starred ? <IconStarFilled size={18} /> : <IconStar size={18} stroke={1.6} />}
                </motion.span>
            </ActionIcon>
        </Tooltip>
    );
}

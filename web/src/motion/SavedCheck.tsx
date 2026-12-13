import { motion, useReducedMotion } from "motion/react";
import { IconCircleCheck } from "@tabler/icons-react";
import { EASE, MOTION } from "./tokens";

/**
 * The check mark of a success toast ("Збережено"): it fades and scales in once, 160 ms. Under reduced motion it shows at
 * once. Used by notifySuccess, so every saved change confirms itself the same way.
 */
export function SavedCheck({ size = 18 }: { size?: number }) {
    const reduce = useReducedMotion();
    return (
        <motion.span
            style={{ display: "inline-flex" }}
            initial={reduce ? false : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: reduce ? 0 : MOTION.saved, ease: EASE }}
        >
            <IconCircleCheck size={size} />
        </motion.span>
    );
}

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CountUp } from "../../motion/CountUp";

/**
 * Compact 64px counter for the home stat row: icon tile, number, label. Becomes a link when `to` is given.
 * A numeric value counts up from 0 the first time it appears; placeholders (skeleton, dash) pass through unchanged.
 */
export function StatTile({ label, value, icon, to }: { label: string; value: ReactNode; icon: ReactNode; to?: string }) {
    const body = (
        <>
            <span className="home-stat-icon" aria-hidden>
                {icon}
            </span>
            <div className="home-stat-text">
                <div className="home-stat-value">{typeof value === "number" ? <CountUp value={value} /> : value}</div>
                <div className="home-stat-label">{label}</div>
            </div>
        </>
    );
    if (to) {
        return (
            <Link to={to} className="home-stat is-link">
                {body}
            </Link>
        );
    }
    return <div className="home-stat">{body}</div>;
}

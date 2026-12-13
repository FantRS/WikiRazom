/*
 * Dictation status for the session. One GET /api/voice/status is shared by every dictation button; a failed request is
 * not kept, so the next mount asks again. When a dictation request is refused for a configuration reason (for example
 * the admin switched the provider to the browser), the status is asked again (SETTINGS_STALE_EVENT). Null while loading,
 * and when voice is off or unreachable.
 */
import { useEffect, useState } from "react";
import { fetchVoiceStatus } from "./client";
import type { VoiceStatus } from "./status";
import { SETTINGS_STALE_EVENT } from "../settings/api";
import { createStatusCache } from "../statusCache";

const cache = createStatusCache<VoiceStatus>(fetchVoiceStatus);

export function useVoiceStatus(): VoiceStatus | null {
    const [status, setStatus] = useState<VoiceStatus | null>(() => cache.peek());
    const [round, setRound] = useState(0);

    useEffect(() => {
        const onStale = () => {
            cache.forget();
            setRound((value) => value + 1);
        };
        window.addEventListener(SETTINGS_STALE_EVENT, onStale);
        return () => window.removeEventListener(SETTINGS_STALE_EVENT, onStale);
    }, []);

    useEffect(() => {
        let active = true;
        cache.get().then(
            (loaded) => {
                if (active) setStatus(loaded);
            },
            () => {
                if (active) setStatus(null);
            },
        );
        return () => {
            active = false;
        };
    }, [round]);

    return status;
}

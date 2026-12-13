/*
 * AI status for the session. One GET /api/ai/status is shared by every component that asks; a failed request is not
 * kept, so the next mount tries again. When a request is refused for a feature or configuration reason, the status is
 * asked again (SETTINGS_STALE_EVENT), so an admin change reaches open tabs without a reload.
 */
import { useEffect, useState } from "react";
import { aiStatus, type AiStatus } from "./client";
import { SETTINGS_STALE_EVENT } from "../settings/api";
import { createStatusCache } from "../statusCache";

export interface AiStatusState {
    enabled: boolean;
    model: string | null;
    /** The status request is still running. */
    loading: boolean;
    /** The status request failed; AI is treated as off. */
    failed: boolean;
}

/**
 * What an admin reads when AI is off. The status does not say which switch is off (the master switch or a missing key),
 * so the text names both. Both are set on the AI settings screen, and they apply on the next request, so no restart.
 */
export const AI_ADMIN_OFF_HINT = "Увімкніть AI і вкажіть ключ API Anthropic в адмін-панелі: Адміністрування → AI. Зміни діють одразу, без перезапуску.";

const cache = createStatusCache<AiStatus>(aiStatus);

function readyState(status: AiStatus): AiStatusState {
    return { enabled: status.enabled, model: status.model, loading: false, failed: false };
}

function initialState(): AiStatusState {
    const known = cache.peek();
    if (known) return readyState(known);
    return { enabled: false, model: null, loading: true, failed: false };
}

export function useAiStatus(): AiStatusState {
    const [state, setState] = useState<AiStatusState>(initialState);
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
            (status) => {
                if (active) setState(readyState(status));
            },
            () => {
                if (active) setState({ enabled: false, model: null, loading: false, failed: true });
            },
        );
        return () => {
            active = false;
        };
    }, [round]);

    return state;
}

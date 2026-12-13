/*
 * How a finished run is recorded on its chat message (AiPanel). Kept apart from the panel so the rule can be tested
 * without the browser. A stop the user pressed keeps the text that arrived, marked as incomplete. A stop before any text
 * is an error. A run that the stream ended on its own (done or error) is never marked as stopped.
 */

export const STOPPED_MESSAGE = "Відповідь зупинено";

export interface RunEnd {
    /** The run's AbortController fired: the Stop button, or a newer request that replaced this run. */
    aborted: boolean;
    /** The stream reported its own end (done or error), so an abort that came later does not change the answer. */
    settled: boolean;
    /** Everything the stream delivered as text. */
    text: string;
}

export interface RunEndPatch {
    streaming: false;
    /** The user stopped the answer after some text arrived: the text is incomplete. */
    stoppedEarly: boolean;
    /** Set only when the user stopped before any text arrived. */
    error?: string;
}

export function runEndPatch(end: RunEnd): RunEndPatch {
    if (!end.aborted || end.settled) return { streaming: false, stoppedEarly: false };
    if (end.text.trim().length > 0) return { streaming: false, stoppedEarly: true };
    return { streaming: false, stoppedEarly: false, error: STOPPED_MESSAGE };
}

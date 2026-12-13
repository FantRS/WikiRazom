import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { PickedQuote } from "../commentAnchor";

/**
 * The quote a selection put into the composer. It belongs to the reading view: leaving it (editing or proposing a change)
 * clears the quote, so the composer does not show it again on the next read. Until the effect has cleared it, a quote from
 * an earlier reading is not returned outside reading either.
 */
export function useCommentQuote(reading: boolean): [PickedQuote | null, Dispatch<SetStateAction<PickedQuote | null>>] {
    const [quote, setQuote] = useState<PickedQuote | null>(null);
    useEffect(() => {
        if (!reading) setQuote(null);
    }, [reading]);
    return [reading ? quote : null, setQuote];
}

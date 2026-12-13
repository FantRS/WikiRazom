import { Component, type ReactNode } from "react";
import { Button } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { isChunkLoadError, reloadedRecently, withReloadStamp } from "../chunkErrors";
import { AppPage, EmptyState } from "./Common";
import { ErrorIllustration } from "./illustrations";

interface RouteErrorBoundaryProps {
    /** Changes with every navigation (location.key). A navigation clears the error, so following a link again retries the page. */
    resetKey: string;
    children: ReactNode;
}

interface RouteErrorBoundaryState {
    failed: boolean;
    resetKey: string;
}

/**
 * Catches an error thrown by a routed page, including a lazy chunk that fails to import. Without a boundary React
 * unmounts the whole root and the screen goes blank. Place it outside the page shell so the sidebar and header keep working.
 */
export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
    constructor(props: RouteErrorBoundaryProps) {
        super(props);
        this.state = { failed: false, resetKey: props.resetKey };
    }

    static getDerivedStateFromError(): Partial<RouteErrorBoundaryState> {
        return { failed: true };
    }

    static getDerivedStateFromProps(props: RouteErrorBoundaryProps, state: RouteErrorBoundaryState): Partial<RouteErrorBoundaryState> | null {
        if (props.resetKey === state.resetKey) return null;
        return { failed: false, resetKey: props.resetKey };
    }

    componentDidCatch(error: unknown) {
        // A chunk from before a deploy, or a dropped request, is fixed by loading the current build. A React.lazy import
        // that rejected stays rejected, so a reload is the only real retry. Reload once per history entry, then show the card.
        if (!isChunkLoadError(error)) return;
        try {
            const now = Date.now();
            const state = window.history.state;
            if (reloadedRecently(state, now)) return;
            window.history.replaceState(withReloadStamp(state, now), "");
            window.location.reload();
        } catch {
            // History or reload is unavailable here: the card's button still reloads the page.
        }
    }

    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <AppPage>
                {/* Same centred layout as the not-found page. */}
                <div className="not-found">
                    <EmptyState
                        illustration={<ErrorIllustration size={176} />}
                        title="Не вдалося відкрити сторінку"
                        description="Можливо, вийшла нова версія вікі або мережа перервала завантаження. Оновіть сторінку, щоб продовжити роботу."
                        action={
                            <Button leftSection={<IconRefresh size={16} />} onClick={() => window.location.reload()}>
                                Оновити
                            </Button>
                        }
                    />
                </div>
            </AppPage>
        );
    }
}

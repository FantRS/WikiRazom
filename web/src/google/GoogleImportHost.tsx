/*
 * The import host: mounted once in the app shell. It takes a request from an entry point, opens the Picker, and shows the
 * dialog that matches the request. Mounted in the shell (not in the screen) so the import outlives the modal that started it.
 * Renders nothing unless google.enabled is on.
 */
import "../styles/google.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMe } from "../components/AuthContext";
import { useSpaceContext } from "../components/SpaceContext";
import { notifyError } from "../notify";
import { useGoogleConfig, type GoogleConfig } from "./config";
import { BatchImportDialog } from "./BatchImportDialog";
import { DocImportDialog } from "./DocImportDialog";
import { SheetImportDialog } from "./SheetImportDialog";
import { pickFromDrive, type PickedFile, type PickKind } from "./picker";
import { subscribeGoogleImport, type ImportRequest } from "./requests";
import { getAccessToken, SCOPE_DRIVE_FILE } from "./token";

interface Session {
    id: number;
    request: ImportRequest;
    files: PickedFile[];
}

function pickKindFor(request: ImportRequest): PickKind {
    if (request.kind === "doc-page" || request.kind === "doc-insert") return "docs";
    if (request.kind === "sheet-insert") return "sheets";
    return "all";
}

/** The message for an admin or a user who starts an import the setup does not allow yet. */
function setupMessage(config: GoogleConfig, isAdmin: boolean): string {
    if (!isAdmin) return "Імпорт з Google Drive ще не налаштовано. Зверніться до адміністратора";
    return `Імпорт з Google Drive не налаштовано: бракує ${config.missing.join(", ")}. Заповніть розділ Google Drive в налаштуваннях`;
}

export function GoogleImportHost() {
    const config = useGoogleConfig();
    const me = useMe();
    const { bumpTree } = useSpaceContext();
    const [session, setSession] = useState<Session | null>(null);

    // The latest settings and user, read by the request handler without re-subscribing.
    const latest = useRef({ config, isAdmin: me.isAdmin });
    const active = useRef(false);
    const opening = useRef(false);
    const counter = useRef(0);

    useEffect(() => {
        latest.current = { config, isAdmin: me.isAdmin };
    }, [config, me.isAdmin]);

    useEffect(() => {
        const open = async (request: ImportRequest) => {
            const current = latest.current;
            if (!current.config.enabled || opening.current || active.current) return;
            if (!current.config.configured) {
                notifyError(new Error(setupMessage(current.config, current.isAdmin)), "Google Drive");
                return;
            }
            opening.current = true;
            try {
                const token = await getAccessToken(current.config, [SCOPE_DRIVE_FILE], { interactive: true });
                const files = await pickFromDrive(current.config, token, pickKindFor(request));
                if (files.length > 0) {
                    counter.current += 1;
                    active.current = true;
                    setSession({ id: counter.current, request, files });
                }
            } catch (error) {
                notifyError(error, "Не вдалося відкрити Google Drive");
            } finally {
                opening.current = false;
            }
        };
        return subscribeGoogleImport((request) => {
            void open(request);
        });
    }, []);

    // Dialogs ask for tokens of the scopes they need. A token that expired is renewed silently by the token module.
    const getToken = useCallback((scopes: readonly string[]) => getAccessToken(latest.current.config, scopes, { interactive: true }), []);
    const close = useCallback(() => { active.current = false; setSession(null); }, []);

    if (!config.enabled || !session) return null;

    const { id, request, files } = session;
    switch (request.kind) {
        case "doc-page":
        case "doc-insert":
            return (
                <DocImportDialog key={id} request={request} files={files} getToken={getToken} onFinished={bumpTree} onClose={close} />
            );
        case "sheet-insert":
            return <SheetImportDialog key={id} request={request} files={files} getToken={getToken} onClose={close} />;
        case "space":
            return (
                <BatchImportDialog
                    key={id}
                    request={request}
                    files={files}
                    config={config}
                    getToken={getToken}
                    onFinished={bumpTree}
                    onClose={close}
                />
            );
    }
}

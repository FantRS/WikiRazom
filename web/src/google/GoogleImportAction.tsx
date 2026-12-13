/*
 * Entry points of the import: a button for the screens (new page, space header) and the items of the editor's insert menu.
 * They render nothing unless google.enabled is on; an admin also sees them while the setup is incomplete, and gets the
 * hint from the host when they click.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { Button, Menu, Tooltip, type ButtonProps } from "@mantine/core";
import { IconBrandGoogleDrive } from "@tabler/icons-react";
import { useMe } from "../components/AuthContext";
import { googleEntryVisible, useGoogleConfig } from "./config";
import { GoogleProductIcon } from "./icons";
import { requestGoogleImport, type ImportRequest } from "./requests";

export interface GoogleImportButtonProps {
    request: ImportRequest;
    label: string;
    variant?: ButtonProps["variant"];
    size?: ButtonProps["size"];
    /** Runs before the import opens: a modal that holds the button closes first, so the Picker can take focus. */
    onBeforeStart?: () => void;
}

export function GoogleImportButton({ request, label, variant = "default", size = "sm", onBeforeStart }: GoogleImportButtonProps) {
    const config = useGoogleConfig();
    const me = useMe();
    if (!googleEntryVisible(config, me.isAdmin)) return null;

    const start = () => {
        onBeforeStart?.();
        requestGoogleImport(request);
    };

    return (
        <Tooltip label="Потрібно заповнити налаштування Google Drive в адмін-панелі" disabled={config.configured} withArrow>
            <Button type="button" variant={variant} size={size} leftSection={<IconBrandGoogleDrive size={16} stroke={1.7} />} onClick={start}>
                {label}
            </Button>
        </Tooltip>
    );
}

export interface GoogleInsertMenuItemsProps {
    editor: BlockNoteEditor<any, any, any>;
    /** The page being edited: its pictures are copied to it. */
    pageId: string | undefined;
}

/** Two items of the editor's insert menu: a table from a sheet, and a document. Both insert at the cursor. */
export function GoogleInsertMenuItems({ editor, pageId }: GoogleInsertMenuItemsProps) {
    const config = useGoogleConfig();
    const me = useMe();
    if (!googleEntryVisible(config, me.isAdmin)) return null;

    return (
        <>
            <Menu.Divider />
            <Menu.Label>Google</Menu.Label>
            <Menu.Item
                leftSection={<GoogleProductIcon kind="spreadsheet" size={16} />}
                onClick={() => requestGoogleImport({ kind: "sheet-insert", editor, pageId })}
            >
                Таблиця з Google Таблиць
            </Menu.Item>
            <Menu.Item
                leftSection={<GoogleProductIcon kind="document" size={16} />}
                onClick={() => requestGoogleImport({ kind: "doc-insert", editor, pageId })}
            >
                Документ з Google Drive
            </Menu.Item>
        </>
    );
}

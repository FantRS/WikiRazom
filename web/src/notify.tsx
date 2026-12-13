import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertCircle, IconAlertTriangle } from "@tabler/icons-react";
import { describeError } from "./format";
import { ApiError } from "./api";
import { SavedCheck } from "./motion/SavedCheck";

const CLOSE_LABEL = { "aria-label": "Закрити повідомлення" };

/** Shared look for every toast: medium radius, hairline border, a status icon in the accent colour. */
const BASE = { radius: "md", withBorder: true, closeButtonProps: CLOSE_LABEL } as const;

export function notifySuccess(message: string, title = "Збережено"): void {
    notifications.show({ ...BASE, title, message, color: "green", icon: <SavedCheck /> });
}

export function notifyWarning(message: string, title: string): void {
    notifications.show({ ...BASE, title, message, color: "orange", icon: <IconAlertTriangle size={18} /> });
}

export function notifyError(error: unknown, title = "Не вдалося виконати дію"): void {
    notifications.show({
        ...BASE,
        title,
        message: describeError(error),
        color: "red",
        autoClose: 6000,
        icon: <IconAlertCircle size={18} />,
    });
}

export function isConflict(error: unknown): boolean {
    return error instanceof ApiError && error.status === 409;
}

/** A save was rejected because the page changed meanwhile; offers a reload that keeps the notice until acted on. */
export function notifyConflict(onReload: () => void): void {
    const id = `conflict-${Date.now()}`;
    notifications.show({
        ...BASE,
        id,
        title: "Сторінку вже змінили",
        color: "orange",
        autoClose: false,
        icon: <IconAlertTriangle size={18} />,
        message: (
            <Group justify="space-between" wrap="nowrap" gap="sm">
                <Text size="sm" c="var(--app-text-muted)">
                    Оновіть сторінку, щоб побачити зміни.
                </Text>
                <Button
                    size="xs"
                    variant="light"
                    color="orange"
                    onClick={() => {
                        notifications.hide(id);
                        onReload();
                    }}
                >
                    Оновити
                </Button>
            </Group>
        ),
    });
}

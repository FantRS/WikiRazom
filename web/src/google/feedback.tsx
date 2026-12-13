/*
 * Toasts of the import that the shared notify helpers do not cover: a warning that the import finished with gaps.
 */
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle } from "@tabler/icons-react";

export function notifyWarning(message: string, title = "Імпорт завершено з застереженнями"): void {
    notifications.show({
        radius: "md",
        withBorder: true,
        title,
        message,
        color: "orange",
        autoClose: 8000,
        closeButtonProps: { "aria-label": "Закрити повідомлення" },
        icon: <IconAlertTriangle size={18} />,
    });
}

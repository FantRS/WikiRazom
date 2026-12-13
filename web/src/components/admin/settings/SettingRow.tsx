import { Badge, Button, Group, PasswordInput, Text } from "@mantine/core";
import type { SettingField } from "../../../settings/types";
import { FieldControl } from "./FieldControl";
import { SOURCE_COLORS, SOURCE_LABELS, asText, isModelField, sourceOf } from "./fieldUtils";

interface SettingRowProps {
    field: SettingField;
    /** The field has a pending change (draft entry). */
    pending: boolean;
    /** The raw draft entry: a new value, or null for a pending reset / clear. */
    draft: unknown;
    /** The value shown in the control (the draft, or the saved value). */
    value: unknown;
    error?: string;
    secretEditing: boolean;
    onChange: (value: unknown) => void;
    /** Resets to env/default on save. */
    onReset: () => void;
    /** Drops the pending change of this field. */
    onUndo: () => void;
    onSecretEdit: () => void;
    onSecretCancel: () => void;
}

/** One field: label, help and source on the left; the control on the right (stacked for model cards). */
export function SettingRow(props: SettingRowProps) {
    const { field, pending, draft, value, error, secretEditing, onChange, onReset, onUndo, onSecretEdit, onSecretCancel } = props;
    const source = sourceOf(field);
    const isSecret = field.type === "secret";
    const stacked = isModelField(field);
    const canReset = !pending && !isSecret && source === "db";
    const resetPending = pending && draft === null;

    const control = isSecret ? (
        <SecretControl
            field={field}
            editing={secretEditing}
            pendingClear={resetPending}
            draftValue={draft}
            error={error}
            onEdit={onSecretEdit}
            onInput={onChange}
            onClear={() => onChange(null)}
            onCancel={() => {
                onSecretCancel();
                onUndo();
            }}
        />
    ) : (
        <FieldControl field={field} value={value} error={error} onChange={onChange} />
    );

    return (
        <div className={`settings-row${stacked ? " is-stacked" : ""}${pending ? " is-dirty" : ""}`} data-key={field.key}>
            <div className="settings-row-info">
                <div className="settings-row-head">
                    <span className="settings-row-title">{field.label}</span>
                    <Badge size="sm" variant="light" color={SOURCE_COLORS[source]} className="settings-source">
                        {SOURCE_LABELS[source]}
                    </Badge>
                    {resetPending && (
                        <Badge size="sm" variant="light" color="orange">
                            Буде скинуто
                        </Badge>
                    )}
                    {canReset && (
                        <Button variant="subtle" color="gray" size="compact-xs" onClick={onReset}>
                            Скинути
                        </Button>
                    )}
                    {pending && !isSecret && (
                        <Button variant="subtle" color="gray" size="compact-xs" onClick={onUndo}>
                            Скасувати зміну
                        </Button>
                    )}
                </div>
                {field.help && <p className="settings-row-help">{field.help}</p>}
                <code className="settings-row-key">{field.key}</code>
            </div>
            <div className="settings-row-control">{control}</div>
        </div>
    );
}

interface SecretControlProps {
    field: SettingField;
    editing: boolean;
    pendingClear: boolean;
    draftValue: unknown;
    error?: string;
    onEdit: () => void;
    onInput: (value: unknown) => void;
    onClear: () => void;
    onCancel: () => void;
}

/** Write-only secret: shows only whether it is set and its last characters. Values are never read back. */
function SecretControl({ field, editing, pendingClear, draftValue, error, onEdit, onInput, onClear, onCancel }: SecretControlProps) {
    const isSet = field.set === true;
    const hint = field.hint;
    // A value set in the environment: the database holds no override, so "clear" would change nothing and is not offered.
    const fromEnv = field.source === "env";
    const unreadable = field.unreadable === true;

    if (editing) {
        return (
            <div className="settings-secret">
                <PasswordInput
                    aria-label={field.label}
                    value={asText(draftValue)}
                    onChange={(event) => onInput(event.currentTarget.value)}
                    placeholder={isSet ? "Нове значення" : "Введіть значення"}
                    autoComplete="new-password"
                    error={error}
                />
                <Group gap="xs" justify="flex-end">
                    <Button variant="subtle" color="gray" size="compact-sm" onClick={onCancel}>
                        Скасувати
                    </Button>
                </Group>
            </div>
        );
    }

    if (pendingClear) {
        return (
            <Group gap="sm" justify="space-between" wrap="nowrap" className="settings-secret-state">
                <Text size="sm" c="var(--app-text-muted)">
                    Буде очищено після збереження
                </Text>
                <Button variant="subtle" color="gray" size="compact-sm" onClick={onCancel}>
                    Скасувати
                </Button>
            </Group>
        );
    }

    // Stored in the database, but this instance cannot decrypt it. Not "not set": clearing is the admin's explicit choice.
    if (unreadable && !isSet) {
        return (
            <Group gap="sm" justify="space-between" wrap="nowrap" className="settings-secret-state">
                <Text size="sm" c="var(--app-text-muted)">
                    Збережено, але цей екземпляр не може його прочитати
                </Text>
                <Button variant="subtle" color="red" size="sm" onClick={onClear}>
                    Очистити
                </Button>
            </Group>
        );
    }

    if (!isSet) {
        return (
            <Group gap="sm" justify="space-between" wrap="nowrap" className="settings-secret-state">
                <Text size="sm" c="var(--app-text-faint)">
                    Не задано
                </Text>
                <Button variant="default" size="sm" onClick={onEdit}>
                    Задати
                </Button>
            </Group>
        );
    }

    if (fromEnv) {
        return (
            <Group gap="sm" justify="space-between" wrap="nowrap" className="settings-secret-state">
                <Text size="sm" className="settings-secret-value">
                    Задано в змінних середовища{hint ? ` · ${hint}` : ""}
                </Text>
                <Button variant="default" size="sm" onClick={onEdit}>
                    Перевизначити
                </Button>
            </Group>
        );
    }

    return (
        <Group gap="sm" justify="space-between" wrap="nowrap" className="settings-secret-state">
            <Text size="sm" className="settings-secret-value">
                Задано{hint ? ` · ${hint}` : ""}
            </Text>
            <Group gap={6} wrap="nowrap">
                <Button variant="default" size="sm" onClick={onEdit}>
                    Змінити
                </Button>
                <Button variant="subtle" color="red" size="sm" onClick={onClear}>
                    Очистити
                </Button>
            </Group>
        </Group>
    );
}

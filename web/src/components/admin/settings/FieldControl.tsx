import { ColorSwatch, MultiSelect, NumberInput, Select, SegmentedControl, Stack, Switch, TagsInput, Text, Textarea, TextInput } from "@mantine/core";
import { IconCircleCheck, IconSparkles } from "@tabler/icons-react";
import { ACCENT_NAMES } from "../../../settings/model";
import type { SettingField, SettingOption } from "../../../settings/types";
import { asList, asText, isModelField, timezoneChoices, timezoneOptions } from "./fieldUtils";

const TIMEZONES = timezoneOptions();

/** Splits "Haiku 5.5 — швидка й дешева" into a title and a note. */
function splitLabel(label: string): [string, string | undefined] {
    const index = label.indexOf(" — ");
    return index === -1 ? [label, undefined] : [label.slice(0, index), label.slice(index + 3)];
}

/** Counter under a text control that has a length limit. */
function Counter({ length, max }: { length: number; max: number }) {
    return (
        <Text size="xs" c="var(--app-text-faint)" ta="right" className="settings-counter">
            {length} / {max}
        </Text>
    );
}

interface FieldControlProps {
    field: SettingField;
    value: unknown;
    error?: string;
    onChange: (value: unknown) => void;
}

/** Type-specific control for every non-secret field. */
export function FieldControl({ field, value, error, onChange }: FieldControlProps) {
    const label = field.label;
    const options: SettingOption[] = field.options ?? [];

    switch (field.type) {
        case "boolean":
            return <Switch size="md" aria-label={label} checked={value === true} onChange={(event) => onChange(event.currentTarget.checked)} />;

        case "integer":
        case "number":
            return (
                <NumberInput
                    aria-label={label}
                    value={typeof value === "number" ? value : asText(value)}
                    onChange={(next) => onChange(next)}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    suffix={field.unit ? ` ${field.unit}` : undefined}
                    allowDecimal={field.type === "number"}
                    clampBehavior="none"
                    placeholder={field.placeholder}
                    error={error}
                />
            );

        case "string":
            return (
                <Stack gap={4}>
                    <TextInput
                        aria-label={label}
                        value={asText(value)}
                        onChange={(event) => onChange(event.currentTarget.value)}
                        placeholder={field.placeholder}
                        error={error}
                    />
                    {field.maxLength !== undefined && <Counter length={asText(value).length} max={field.maxLength} />}
                </Stack>
            );

        case "text":
            return (
                <Stack gap={4}>
                    <Textarea
                        aria-label={label}
                        autosize
                        minRows={3}
                        maxRows={12}
                        value={asText(value)}
                        onChange={(event) => onChange(event.currentTarget.value)}
                        placeholder={field.placeholder}
                        error={error}
                    />
                    {field.maxLength !== undefined && <Counter length={asText(value).length} max={field.maxLength} />}
                </Stack>
            );

        case "select":
            if (isModelField(field)) return <ModelCards field={field} value={value} error={error} onChange={onChange} />;
            if (options.length <= 4) {
                const current = options.find((option) => option.value === asText(value));
                return (
                    <Stack gap={6} align="flex-end">
                        <SegmentedControl
                            size="sm"
                            aria-label={label}
                            data={options.map((option) => ({ value: option.value, label: option.label }))}
                            value={asText(value)}
                            onChange={(next) => onChange(next)}
                        />
                        {current?.description && (
                            <Text size="xs" c="var(--app-text-faint)">
                                {current.description}
                            </Text>
                        )}
                    </Stack>
                );
            }
            return (
                <Select
                    aria-label={label}
                    data={options.map((option) => ({ value: option.value, label: option.label }))}
                    value={asText(value) || null}
                    onChange={(next) => {
                        if (next !== null) onChange(next);
                    }}
                    allowDeselect={false}
                    searchable
                    error={error}
                />
            );

        case "multiselect":
            return (
                <MultiSelect
                    aria-label={label}
                    data={options.map((option) => ({ value: option.value, label: option.label }))}
                    value={asList(value)}
                    onChange={(next) => onChange(next)}
                    searchable
                    clearable
                    placeholder="Оберіть значення"
                    error={error}
                />
            );

        case "list":
            return (
                <Stack gap={4}>
                    <TagsInput
                        aria-label={label}
                        value={asList(value)}
                        onChange={(next) => onChange(next)}
                        maxTags={field.max}
                        clearable
                        placeholder={field.placeholder ?? "Введіть і натисніть Enter"}
                        error={error}
                    />
                    {field.max !== undefined && (
                        <Text size="xs" c="var(--app-text-faint)" ta="right">
                            {asList(value).length} з {field.max}
                        </Text>
                    )}
                </Stack>
            );

        case "color": {
            const names = options.length > 0 ? options.map((option) => option.value) : [...ACCENT_NAMES];
            const current = asText(value);
            const nameOf = (name: string) => options.find((option) => option.value === name)?.label ?? name;
            return (
                <Stack gap={6} align="flex-end">
                    <div className="settings-swatches" role="radiogroup" aria-label={label}>
                        {names.map((name) => {
                            const active = name === current;
                            return (
                                <button
                                    key={name}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    aria-label={nameOf(name)}
                                    title={nameOf(name)}
                                    className={`settings-swatch${active ? " is-active" : ""}`}
                                    onClick={() => onChange(name)}
                                >
                                    <ColorSwatch color={name} size={22} withShadow={false} />
                                </button>
                            );
                        })}
                    </div>
                    <Text size="xs" c="var(--app-text-faint)">
                        {current ? nameOf(current) : "Не обрано"}
                    </Text>
                    {error && (
                        <Text size="xs" c="red">
                            {error}
                        </Text>
                    )}
                </Stack>
            );
        }

        case "timezone": {
            const zone = asText(value);
            return (
                <Select
                    aria-label={label}
                    data={timezoneChoices(TIMEZONES, zone)}
                    value={zone || null}
                    onChange={(next) => {
                        if (next !== null) onChange(next);
                    }}
                    allowDeselect={false}
                    searchable
                    nothingFoundMessage="Нічого не знайдено"
                    maxDropdownHeight={280}
                    error={error}
                />
            );
        }

        case "time":
            return (
                <TextInput
                    aria-label={label}
                    type="time"
                    maw={180}
                    value={asText(value)}
                    onChange={(event) => onChange(event.currentTarget.value)}
                    error={error}
                />
            );

        default:
            // Unknown type from a newer server: show the value read-only instead of breaking the page.
            return (
                <Text size="sm" c="var(--app-text-muted)">
                    {asText(value) || String(value ?? "—")}
                </Text>
            );
    }
}

interface ModelCardsProps {
    field: SettingField;
    value: unknown;
    error?: string;
    onChange: (value: unknown) => void;
}

/** Model choice as cards: each card shows the model's name, its note and its identifier. */
function ModelCards({ field, value, error, onChange }: ModelCardsProps) {
    const current = asText(value);
    return (
        <div className="settings-model">
            <div className="settings-model-cards" role="radiogroup" aria-label={field.label}>
                {(field.options ?? []).map((option) => {
                    const [title, note] = splitLabel(option.label);
                    const active = option.value === current;
                    return (
                        <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`settings-model-card${active ? " is-active" : ""}`}
                            onClick={() => onChange(option.value)}
                        >
                            <span className="settings-model-card-head">
                                <span className="settings-model-card-icon" aria-hidden>
                                    <IconSparkles size={15} stroke={1.8} />
                                </span>
                                <span className="settings-model-card-title">{title}</span>
                                {active && <IconCircleCheck size={16} stroke={1.8} className="settings-model-card-check" aria-hidden />}
                            </span>
                            {(option.description ?? note) && <span className="settings-model-card-desc">{option.description ?? note}</span>}
                            <span className="settings-model-card-id">{option.value}</span>
                        </button>
                    );
                })}
            </div>
            {error && (
                <Text size="xs" c="red" mt={6}>
                    {error}
                </Text>
            )}
        </div>
    );
}

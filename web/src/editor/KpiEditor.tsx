/*
 * Key indicators editor modal: one group of fields per indicator, add and remove buttons (up to four indicators), and a
 * live preview drawn by the real cards. The form works on strings and only becomes a KpiSpec through parseKpiSpec, so
 * saving and reading share one validator.
 */
import { useMemo, useState } from "react";
import { ActionIcon, Alert, Button, Group, Modal, Select, Stack, Text, TextInput } from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import { KPI_LIMITS, KPI_MAX_ITEMS, KPI_MIN_ITEMS, parseKpiSpec, type KpiGoodWhen, type KpiSpec, type KpiTrend } from "./kpiSpec";
import { KpiView } from "./KpiView";

export interface KpiEditorProps {
    opened: boolean;
    /** Indicators to edit. A new block starts from the sample spec of the slash menu. */
    spec: KpiSpec;
    onClose: () => void;
    onSave: (spec: KpiSpec) => void;
}

/** The trend choice of the form: "none" stands for no trend, which the spec leaves out. */
type TrendChoice = KpiTrend | "none";

interface DraftItem {
    label: string;
    value: string;
    unit: string;
    delta: string;
    trend: TrendChoice;
    goodWhen: KpiGoodWhen;
    caption: string;
}

interface Draft {
    items: DraftItem[];
}

const TREND_OPTIONS: { value: TrendChoice; label: string }[] = [
    { value: "none", label: "Немає" },
    { value: "up", label: "Зростання" },
    { value: "down", label: "Спадання" },
    { value: "flat", label: "Без змін" },
];

const GOOD_WHEN_OPTIONS: { value: KpiGoodWhen; label: string }[] = [
    { value: "up", label: "Зростає" },
    { value: "down", label: "Спадає" },
];

const EMPTY_ITEM: DraftItem = { label: "", value: "", unit: "", delta: "", trend: "none", goodWhen: "up", caption: "" };

function draftFromSpec(spec: KpiSpec): Draft {
    return {
        items: spec.items.map((item) => ({
            label: item.label,
            value: item.value,
            unit: item.unit ?? "",
            delta: item.delta ?? "",
            trend: item.trend ?? "none",
            goodWhen: item.goodWhen ?? "up",
            caption: item.caption ?? "",
        })),
    };
}

/** Raw object for parseKpiSpec. Empty optional fields and the "no trend" choice are left out of the spec. */
function rawFromDraft(draft: Draft): Record<string, unknown> {
    return {
        items: draft.items.map((item) => ({
            label: item.label.trim(),
            value: item.value.trim(),
            ...(item.unit.trim() ? { unit: item.unit.trim() } : {}),
            ...(item.delta.trim() ? { delta: item.delta.trim() } : {}),
            ...(item.trend !== "none" ? { trend: item.trend, goodWhen: item.goodWhen } : {}),
            ...(item.caption.trim() ? { caption: item.caption.trim() } : {}),
        })),
    };
}

interface KpiFormProps {
    initial: KpiSpec;
    onSave: (spec: KpiSpec) => void;
    onClose: () => void;
}

function KpiForm({ initial, onSave, onClose }: KpiFormProps) {
    const [draft, setDraft] = useState<Draft>(() => draftFromSpec(initial));
    const result = useMemo(() => parseKpiSpec(JSON.stringify(rawFromDraft(draft))), [draft]);

    const updateItem = (index: number, patch: Partial<DraftItem>) =>
        setDraft((current) => ({ items: current.items.map((item, at) => (at === index ? { ...item, ...patch } : item)) }));

    const addItem = () => setDraft((current) => ({ items: [...current.items, { ...EMPTY_ITEM }] }));

    const removeItem = (index: number) => setDraft((current) => ({ items: current.items.filter((_, at) => at !== index) }));

    const save = () => {
        if (result.ok) onSave(result.spec);
    };

    return (
        <Stack gap="lg">
            <div>
                <Text component="div" size="sm" fw={600} mb={8}>
                    Попередній перегляд
                </Text>
                {result.ok ? (
                    <KpiView spec={result.spec} />
                ) : (
                    <Alert color="orange" variant="light" title="Показники ще не готові">
                        {result.error}
                    </Alert>
                )}
            </div>

            <Stack gap="md">
                {draft.items.map((item, index) => (
                    <section key={index} className="kpi-editor-item" aria-label={`Показник ${index + 1}`}>
                        <Group justify="space-between" align="center" mb={8}>
                            <Text size="sm" fw={600}>
                                Показник {index + 1}
                            </Text>
                            <ActionIcon
                                variant="subtle"
                                color="gray"
                                aria-label={`Видалити показник ${index + 1}`}
                                disabled={draft.items.length <= KPI_MIN_ITEMS}
                                onClick={() => removeItem(index)}
                            >
                                <IconTrash size={16} />
                            </ActionIcon>
                        </Group>
                        <div className="kpi-editor-fields">
                            <TextInput
                                label="Назва"
                                placeholder="Наприклад: Нових клієнтів"
                                maxLength={KPI_LIMITS.label}
                                value={item.label}
                                onChange={(event) => updateItem(index, { label: event.currentTarget.value })}
                            />
                            <TextInput
                                label="Значення"
                                placeholder="128"
                                maxLength={KPI_LIMITS.value}
                                value={item.value}
                                onChange={(event) => updateItem(index, { value: event.currentTarget.value })}
                            />
                            <TextInput
                                label="Одиниця"
                                placeholder="%, грн, шт."
                                maxLength={KPI_LIMITS.unit}
                                value={item.unit}
                                onChange={(event) => updateItem(index, { unit: event.currentTarget.value })}
                            />
                            <TextInput
                                label="Зміна"
                                placeholder="+12 %"
                                maxLength={KPI_LIMITS.delta}
                                value={item.delta}
                                onChange={(event) => updateItem(index, { delta: event.currentTarget.value })}
                            />
                            <Select
                                label="Напрямок"
                                data={TREND_OPTIONS}
                                value={item.trend}
                                allowDeselect={false}
                                onChange={(value) => value && updateItem(index, { trend: value as TrendChoice })}
                            />
                            <Select
                                label="Добре, коли показник"
                                data={GOOD_WHEN_OPTIONS}
                                value={item.goodWhen}
                                allowDeselect={false}
                                disabled={item.trend === "none" || item.trend === "flat"}
                                onChange={(value) => value && updateItem(index, { goodWhen: value as KpiGoodWhen })}
                            />
                            <TextInput
                                className="kpi-editor-wide"
                                label="Примітка"
                                placeholder="за місяць, проти плану"
                                maxLength={KPI_LIMITS.caption}
                                value={item.caption}
                                onChange={(event) => updateItem(index, { caption: event.currentTarget.value })}
                            />
                        </div>
                    </section>
                ))}
                <div>
                    <Button
                        variant="default"
                        size="sm"
                        leftSection={<IconPlus size={14} />}
                        onClick={addItem}
                        disabled={draft.items.length >= KPI_MAX_ITEMS}
                    >
                        Додати показник
                    </Button>
                </div>
            </Stack>

            <Group justify="flex-end" gap={8}>
                <Button variant="default" onClick={onClose}>
                    Скасувати
                </Button>
                <Button onClick={save} disabled={!result.ok}>
                    Зберегти показники
                </Button>
            </Group>
        </Stack>
    );
}

/** Modal that edits the indicators of one block. The form is mounted per opening, so every session starts from the stored spec. */
export function KpiEditor({ opened, spec, onClose, onSave }: KpiEditorProps) {
    return (
        <Modal opened={opened} onClose={onClose} title="Ключові показники" size="lg" centered>
            {opened && <KpiForm initial={spec} onSave={onSave} onClose={onClose} />}
        </Modal>
    );
}

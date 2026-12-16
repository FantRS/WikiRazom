/*
 * Import of a Google Sheet into the open editor: a tab and an optional A1 range are chosen, the values are read and the
 * first rows shown, then the data goes in as a Markdown table or as a chart block (the chart editor opens on that data).
 * Several sheets go one after another.
 */
import { useEffect, useState } from "react";
import { Alert, Button, Group, Loader, Modal, Select, Stack, Table, Text, TextInput } from "@mantine/core";
import { pluralUk } from "../format";
import { notifyError, notifySuccess } from "../notify";
import { chartFromMatrix, markdownTable, normalizeMatrix, A1_RANGE, PREVIEW_ROWS, sheetRange } from "./sheets";
import { chartBlocks, insertBlocksAtCursor, markdownBlocks, type Blocks } from "./insert";
import { describeGoogleError } from "./errors";
import { sheetTabs, sheetValues, type SheetTab } from "./drive";
import type { PickedFile } from "./picker";
import type { ImportRequest } from "./requests";
import { SCOPE_DRIVE_FILE, SCOPE_SHEETS_READ } from "./token";

type SheetRequest = Extract<ImportRequest, { kind: "sheet-insert" }>;

export interface SheetImportDialogProps {
    request: SheetRequest;
    files: PickedFile[];
    getToken: (scopes: readonly string[]) => Promise<string>;
    onClose: () => void;
}

export function SheetImportDialog({ request, files, getToken, onClose }: SheetImportDialogProps) {
    const [index, setIndex] = useState(0);
    const [phase, setPhase] = useState<"loading" | "ready" | "error" | "busy">("loading");
    const [loadError, setLoadError] = useState<string | null>(null);
    const [tabs, setTabs] = useState<SheetTab[]>([]);
    const [tab, setTab] = useState<string | null>(null);
    const [range, setRange] = useState("");
    const [rangeError, setRangeError] = useState<string | null>(null);
    const [values, setValues] = useState<string[][] | null>(null);

    const file = files[index];
    const busy = phase === "busy";

    // The tabs of the spreadsheet, read with the Drive scope only.
    useEffect(() => {
        let alive = true;
        setPhase("loading");
        setLoadError(null);
        setTabs([]);
        setTab(null);
        setRange("");
        setRangeError(null);
        setValues(null);
        getToken([SCOPE_DRIVE_FILE])
            .then((token) => sheetTabs(token, file.id))
            .then(
                (list) => {
                    if (!alive) return;
                    setTabs(list);
                    setTab(list[0]?.title ?? null);
                    if (list.length === 0) {
                        setLoadError("У таблиці немає аркушів");
                        setPhase("error");
                    } else {
                        setPhase("ready");
                    }
                },
                (error: unknown) => {
                    if (!alive) return;
                    setLoadError(describeGoogleError(error));
                    setPhase("error");
                },
            );
        return () => {
            alive = false;
        };
    }, [index]);

    const loadValues = async () => {
        if (!tab) return;
        const part = range.trim();
        if (part && !A1_RANGE.test(part)) {
            setRangeError("Діапазон у форматі A1:F50, наприклад B2:D20");
            return;
        }
        setRangeError(null);
        setPhase("busy");
        try {
            // Reading values needs the Sheets scope, which is asked for here and only here.
            const token = await getToken([SCOPE_DRIVE_FILE, SCOPE_SHEETS_READ]);
            setValues(normalizeMatrix(await sheetValues(token, file.id, sheetRange(tab, part))));
        } catch (error) {
            notifyError(error, "Не вдалося завантажити таблицю");
        } finally {
            setPhase("ready");
        }
    };

    const advance = () => {
        if (index + 1 < files.length) setIndex(index + 1);
        else onClose();
    };

    const insert = (blocks: Blocks, message: string) => {
        try {
            insertBlocksAtCursor(request.editor, blocks);
        } catch (error) {
            notifyError(error, "Не вдалося вставити в текст");
            return;
        }
        notifySuccess(message, "Google Таблиці");
        advance();
    };

    const insertTable = () => {
        if (!values) return;
        const markdown = markdownTable(values);
        if (!markdown) {
            notifyError(new Error("У діапазоні немає даних"), "Таблицю не вставлено");
            return;
        }
        insert(markdownBlocks(request.editor, markdown), `Вставлено таблицю «${file.name}»`);
    };

    const insertChart = () => {
        if (!values) return;
        const spec = chartFromMatrix(values);
        if (!spec) {
            notifyError(new Error("Немає числових стовпців для графіка. Оберіть діапазон із числами"), "Графік не вставлено");
            return;
        }
        insert(chartBlocks(spec), `Вставлено графік «${file.name}»`);
    };

    const previewRows = values ? values.slice(1, 1 + PREVIEW_ROWS) : [];
    const dataRows = values ? Math.max(0, values.length - 1) : 0;
    const hasData = values !== null && values.length > 0 && values[0].length > 0;

    return (
        <Modal opened onClose={onClose} title="Таблиця з Google Таблиць" size="xl" centered closeOnClickOutside={!busy} withCloseButton={!busy} closeOnEscape={!busy}>
            <Stack gap="md">
                {files.length > 1 && (
                    <Text size="sm" c="var(--app-text-muted)">
                        Таблиця {index + 1} з {files.length}: {file.name}
                    </Text>
                )}

                {phase === "loading" && (
                    <Group gap="sm">
                        <Loader size="sm" />
                        <Text size="sm" c="var(--app-text-muted)">
                            Читаємо аркуші
                        </Text>
                    </Group>
                )}
                {phase === "error" && (
                    <Alert color="red" variant="light" title="Не вдалося відкрити таблицю">
                        {loadError}
                    </Alert>
                )}

                {tabs.length > 0 && (
                    <Group grow align="flex-start">
                        <Select
                            label="Аркуш"
                            data={tabs.map((item) => ({ value: item.title, label: item.title }))}
                            value={tab}
                            onChange={setTab}
                            allowDeselect={false}
                            disabled={busy}
                        />
                        <TextInput
                            label="Діапазон"
                            description="Необов'язково. Порожньо: весь аркуш"
                            placeholder="A1:F50"
                            value={range}
                            onChange={(event) => setRange(event.currentTarget.value)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") void loadValues();
                            }}
                            error={rangeError}
                            disabled={busy}
                        />
                    </Group>
                )}

                {tabs.length > 0 && (
                    <Group>
                        <Button variant="default" onClick={() => void loadValues()} loading={busy} disabled={!tab}>
                            Завантажити дані
                        </Button>
                    </Group>
                )}

                {values && values.length === 0 && (
                    <Alert color="gray" variant="light">
                        У цьому діапазоні немає даних
                    </Alert>
                )}

                {values && hasData && (
                    <div>
                        <div className="google-table-scroll">
                            <Table withTableBorder withColumnBorders highlightOnHover verticalSpacing="xs">
                                <Table.Thead>
                                    <Table.Tr>
                                        {values[0].map((cell, column) => (
                                            <Table.Th key={column}>{cell || `Колонка ${column + 1}`}</Table.Th>
                                        ))}
                                    </Table.Tr>
                                </Table.Thead>
                                <Table.Tbody>
                                    {previewRows.map((row, rowIndex) => (
                                        <Table.Tr key={rowIndex}>
                                            {row.map((cell, column) => (
                                                <Table.Td key={column}>{cell}</Table.Td>
                                            ))}
                                        </Table.Tr>
                                    ))}
                                </Table.Tbody>
                            </Table>
                        </div>
                        <Text size="xs" c="var(--app-text-faint)" mt={6}>
                            {/* "з" takes the genitive: "рядка" for 1, 21, 31 ..., "рядків" for the rest. */}
                            Показано {Math.min(PREVIEW_ROWS, dataRows)} з {dataRows} {pluralUk(dataRows, "рядка", "рядків", "рядків")}
                        </Text>
                    </div>
                )}

                <Group justify="space-between" wrap="wrap" gap="sm">
                    {files.length > 1 ? (
                        <Button variant="subtle" color="gray" onClick={advance} disabled={busy}>
                            Пропустити
                        </Button>
                    ) : (
                        <span />
                    )}
                    <Group gap="sm">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button variant="default" onClick={insertChart} disabled={!hasData || busy}>
                            Вставити як графік
                        </Button>
                        <Button onClick={insertTable} disabled={!hasData || busy}>
                            Вставити як таблицю
                        </Button>
                    </Group>
                </Group>
            </Stack>
        </Modal>
    );
}

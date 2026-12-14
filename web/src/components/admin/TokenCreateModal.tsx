import { useEffect, useState, type ReactNode } from "react";
import { Alert, Badge, Button, Checkbox, Chip, Code, CopyButton, Group, Modal, MultiSelect, Select, Stack, Text, TextInput } from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { IconAlertTriangle, IconCheck, IconCopy } from "@tabler/icons-react";
import { api, type CreatedToken, type Level, type SearchHit } from "../../api";
import { MCP_TOOLS } from "../../mcpTools";
import { atLeast, LEVEL_LABELS, TOKEN_MAX_LEVELS, levelSelectData } from "../../levels";
import { endOfDayIso, pluralUk } from "../../format";
import { useAsync } from "../../hooks";
import { notifyError } from "../../notify";
import { AdminDatesProvider, addLocalDays, localDateValue } from "./adminDates";

interface TokenCreateModalProps {
    opened: boolean;
    onClose: () => void;
    agentId: string;
    onCreated: () => void;
}

const MAX_LEVEL_DATA = levelSelectData(TOKEN_MAX_LEVELS);

/** Tools an agent may get at a given ceiling level (the rest are shown disabled). */
function allowedTools(maxLevel: Level): string[] {
    return MCP_TOOLS.filter((tool) => atLeast(maxLevel, tool.level)).map((tool) => tool.name);
}

/** Quick expiry choices, in days from today. */
const EXPIRY_PRESET_DAYS = [30, 90, 180, 365] as const;

export function TokenCreateModal({ opened, onClose, agentId, onCreated }: TokenCreateModalProps) {
    const spaces = useAsync(opened ? () => api.listSpaces() : null, [opened]);

    const [name, setName] = useState("");
    const [spaceIds, setSpaceIds] = useState<string[]>([]);
    const [pageIds, setPageIds] = useState<string[]>([]);
    const [pageLabels, setPageLabels] = useState<Record<string, string>>({});
    const [pageQuery, setPageQuery] = useState("");
    const [pageHits, setPageHits] = useState<SearchHit[]>([]);
    const [maxLevel, setMaxLevel] = useState<Level>("read");
    const [tools, setTools] = useState<string[]>(() => allowedTools("read"));
    const [expires, setExpires] = useState("");
    const [busy, setBusy] = useState(false);
    const [created, setCreated] = useState<CreatedToken | null>(null);

    // Start from a clean form every time the dialog opens.
    useEffect(() => {
        if (opened) return;
        setName("");
        setSpaceIds([]);
        setPageIds([]);
        setPageLabels({});
        setPageQuery("");
        setPageHits([]);
        setMaxLevel("read");
        setTools(allowedTools("read"));
        setExpires("");
        setCreated(null);
    }, [opened]);

    // Page picker: search while typing, keep labels of already picked pages.
    useEffect(() => {
        const term = pageQuery.trim();
        if (term.length < 2) {
            setPageHits([]);
            return;
        }
        let stale = false;
        const timer = window.setTimeout(() => {
            api.search(term, { limit: 15 })
                .then((hits) => {
                    if (stale) return;
                    setPageHits(hits);
                    setPageLabels((prev) => {
                        const next = { ...prev };
                        for (const hit of hits) next[hit.pageId] = `${hit.title || "Без назви"} · ${hit.spaceKey}`;
                        return next;
                    });
                })
                .catch(() => {
                    if (!stale) setPageHits([]);
                });
        }, 250);
        return () => {
            stale = true;
            window.clearTimeout(timer);
        };
    }, [pageQuery]);

    const pageData = Array.from(
        new Map(
            [...pageIds, ...pageHits.map((hit) => hit.pageId)].map((id) => [id, { value: id, label: pageLabels[id] ?? id }]),
        ).values(),
    );

    const spaceData = (spaces.data ?? []).map((space) => ({ value: space.id, label: space.name }));

    /** One sentence that says what the token can reach, so the scope pickers never have to be read as a whole. */
    const scopeSummary = (): string => {
        const spaceNames = spaceIds.map((id) => spaceData.find((s) => s.value === id)?.label ?? "простір");
        const pageNames = pageIds.map((id) => pageLabels[id] ?? "сторінка");
        const parts: string[] = [];
        if (spaceNames.length) parts.push(`просторами: ${spaceNames.join(", ")}`);
        if (pageNames.length) parts.push(`сторінками: ${pageNames.join(", ")}`);
        if (parts.length === 0) return "Токен не обмежено просторами: діє в усіх просторах, де агент має право.";
        const pagesNote = pageNames.length ? " Сторінка відкриває лише себе і свої підсторінки." : "";
        return `Токен обмежено ${parts.join(" і ")}.${pagesNote}`;
    };

    const changeMaxLevel = (level: Level) => {
        setMaxLevel(level);
        // Reset tool selection to everything the new ceiling allows.
        setTools(allowedTools(level).filter(name => name !== "create_space"));
    };

    const allowed = allowedTools(maxLevel);
    const allAllowedSelected = !tools.includes("create_space") && allowed.every((tool) => tool === "create_space" || tools.includes(tool));

    const submit = async () => {
        if (!name.trim() || busy) return;
        setBusy(true);
        try {
            const result = await api.createToken(agentId, {
                name: name.trim(),
                spaceIds: spaceIds.length > 0 ? spaceIds : null,
                pageIds: pageIds.length > 0 ? pageIds : null,
                maxLevel,
                // null means "every tool allowed by maxLevel"; send an explicit list only when the user narrowed it.
                tools: allAllowedSelected ? null : tools.filter((tool) => allowed.includes(tool)),
                expiresAt: expires ? endOfDayIso(expires) : null,
            });
            setCreated(result);
            onCreated();
        } catch (error) {
            notifyError(error, "Не вдалося створити токен");
        } finally {
            setBusy(false);
        }
    };

    // The earliest allowed expiry is tomorrow, in local time.
    const tomorrow = addLocalDays(new Date(), 1);

    return (
        <Modal
            opened={opened}
            onClose={onClose}
            title={created ? "Токен створено" : "Новий токен"}
            size="lg"
            centered
            radius="lg"
            // Esc, a backdrop click and the X would drop the one-time token for good (the server keeps only a hash),
            // so while it is shown only "Готово" closes the dialog.
            closeOnEscape={!created}
            closeOnClickOutside={!created}
            withCloseButton={!created}
        >
            {created ? (
                <TokenResult token={created.token} onDone={onClose} />
            ) : (
                <Stack gap={0} className="token-form">
                    <TokenStep index={1} title="Ідентифікація" description="Назва для списку токенів і строк дії.">
                        <Stack gap="md">
                            <TextInput
                                label="Назва"
                                placeholder="Наприклад, Асистент підтримки"
                                value={name}
                                onChange={(event) => setName(event.currentTarget.value)}
                                required
                                maxLength={120}
                                data-autofocus
                            />
                            <AdminDatesProvider>
                                <Stack gap={8}>
                                    <DatePickerInput
                                        label="Дійсний до"
                                        description="Необов'язково. Порожньо означає без строку дії"
                                        placeholder="Без строку дії"
                                        locale="uk"
                                        valueFormat="D MMMM YYYY"
                                        minDate={tomorrow}
                                        value={expires || null}
                                        onChange={(value) => setExpires(value ? value.slice(0, 10) : "")}
                                        clearable
                                    />
                                    <Group gap={6} role="group" aria-label="Швидкий вибір строку дії">
                                        {EXPIRY_PRESET_DAYS.map((days) => {
                                            const target = localDateValue(addLocalDays(new Date(), days));
                                            return (
                                                <Chip
                                                    key={days}
                                                    size="xs"
                                                    variant="outline"
                                                    checked={expires === target}
                                                    onChange={(checked) => setExpires(checked ? target : "")}
                                                >
                                                    {`${days} ${pluralUk(days, "день", "дні", "днів")}`}
                                                </Chip>
                                            );
                                        })}
                                    </Group>
                                </Stack>
                            </AdminDatesProvider>
                        </Stack>
                    </TokenStep>

                    <TokenStep index={2} title="Область доступу" description="Де агент може діяти і з яким рівнем.">
                        <Stack gap="md">
                            <MultiSelect
                                label="Простори"
                                description="Порожньо: токен діє в усіх просторах, де агент має право. Вибрані простори обмежують токен"
                                placeholder="Усі доступні"
                                data={spaceData}
                                value={spaceIds}
                                onChange={setSpaceIds}
                                searchable
                                clearable
                                clearButtonProps={{ "aria-label": "Очистити простори" }}
                                nothingFoundMessage="Просторів не знайдено"
                            />

                            <MultiSelect
                                label="Сторінки"
                                description="Необов'язково. Вибрана сторінка відкриває лише її піддерево. Почніть вводити назву для пошуку"
                                placeholder="Без обмеження за сторінками"
                                data={pageData}
                                value={pageIds}
                                onChange={setPageIds}
                                searchValue={pageQuery}
                                onSearchChange={setPageQuery}
                                filter={({ options }) => options}
                                searchable
                                clearable
                                clearButtonProps={{ "aria-label": "Очистити сторінки" }}
                                nothingFoundMessage={pageQuery.trim().length < 2 ? "Введіть щонайменше 2 символи" : "Нічого не знайдено"}
                            />

                            <Text size="sm" c="var(--app-text-muted)" className="token-scope" role="status" aria-live="polite">
                                {scopeSummary()}
                            </Text>

                            <Select
                                label="Максимальний рівень"
                                description="Стеля для всіх дій токена. Токен ніколи не отримає більше, ніж має агент"
                                data={MAX_LEVEL_DATA}
                                value={maxLevel}
                                onChange={(value) => value && changeMaxLevel(value as Level)}
                                allowDeselect={false}
                            />
                        </Stack>
                    </TokenStep>

                    <TokenStep
                        index={3}
                        title="Інструменти MCP"
                        description={`Інструменти вище за рівень «${LEVEL_LABELS[maxLevel]}» недоступні.`}
                        last
                        action={
                            <Group gap={4} wrap="nowrap">
                                <Button size="compact-xs" variant="subtle" onClick={() => setTools(allowed.filter(name => name !== "create_space"))}>
                                    Усі дозволені
                                </Button>
                                <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setTools([])}>
                                    Жодного
                                </Button>
                            </Group>
                        }
                    >
                        <div className="tool-list" role="group" aria-label="Інструменти MCP">
                            {MCP_TOOLS.map((tool) => {
                                const enabled = atLeast(maxLevel, tool.level);
                                return (
                                    <div key={tool.name} className={`tool-row${enabled ? "" : " is-disabled"}`}>
                                        <Checkbox
                                            disabled={!enabled}
                                            checked={enabled && tools.includes(tool.name)}
                                            onChange={(event) => {
                                                const checked = event.currentTarget.checked;
                                                setTools((prev) =>
                                                    checked
                                                        ? [...prev.filter((t) => t !== tool.name), tool.name]
                                                        : prev.filter((t) => t !== tool.name),
                                                );
                                            }}
                                            aria-label={`Інструмент ${tool.name}`}
                                        />
                                        <div className="tool-row-text">
                                            <Group gap={8} wrap="nowrap" align="center">
                                                <Code fz={12}>{tool.name}</Code>
                                                <Badge size="xs" variant="light" color="gray">
                                                    {LEVEL_LABELS[tool.level]}
                                                </Badge>
                                            </Group>
                                            <Text size="sm" c={enabled ? "var(--app-text-muted)" : "var(--app-text-faint)"} mt={2}>
                                                {tool.description}
                                            </Text>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </TokenStep>

                    <Group justify="flex-end" gap="xs" className="token-actions">
                        <Button variant="default" onClick={onClose} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button onClick={() => void submit()} loading={busy} disabled={!name.trim()}>
                            Створити токен
                        </Button>
                    </Group>
                </Stack>
            )}
        </Modal>
    );
}

/** One numbered section of the form: a stepper-like rail with an index, a title and the controls below. */
function TokenStep({
    index,
    title,
    description,
    action,
    last,
    children,
}: {
    index: number;
    title: string;
    description: string;
    action?: ReactNode;
    last?: boolean;
    children: ReactNode;
}) {
    return (
        <section className={`token-step${last ? " is-last" : ""}`}>
            <div className="token-step-head">
                <span className="token-step-index" aria-hidden>
                    {index}
                </span>
                <div className="token-step-titles">
                    <div className="token-step-title">{title}</div>
                    <div className="token-step-desc">{description}</div>
                </div>
                {action}
            </div>
            <div className="token-step-body">{children}</div>
        </section>
    );
}

function TokenResult({ token, onDone }: { token: string; onDone: () => void }) {
    const origin = window.location.origin;
    const mcpUrl = `${origin}/mcp`;
    const jsonConfig = JSON.stringify({
        mcpServers: {
            "wikirazom": {
                type: "http",
                url: mcpUrl,
                headers: { Authorization: `Bearer ${token}` },
            },
        },
    });
    const claudeCommand = `claude mcp add --transport http wikirazom ${mcpUrl} --header "Authorization: Bearer ${token}"`;
    // Studio: a separate MCP server under /studio/mcp that accepts the same token.
    const studioMcpUrl = `${origin}/studio/mcp`;
    const studioJsonConfig = JSON.stringify({
        mcpServers: {
            "wikirazom-studio": {
                type: "http",
                url: studioMcpUrl,
                headers: { Authorization: `Bearer ${token}` },
            },
        },
    });
    const studioClaudeCommand = `claude mcp add --transport http wikirazom-studio ${studioMcpUrl} --header "Authorization: Bearer ${token}"`;

    return (
        <Stack gap="lg">
            <Alert color="orange" variant="light" radius="md" icon={<IconAlertTriangle size={18} />} title="Збережіть токен зараз">
                Токен показується лише один раз. Після закриття цього вікна побачити його знову буде неможливо.
            </Alert>

            <CodeBlock label="Токен" value={token} secret />
            <CodeBlock label="Конфігурація MCP-клієнта (JSON)" value={jsonConfig} />
            <CodeBlock label="Команда для Claude Code" value={claudeCommand} />

            <div className="token-result-studio">
                <Text size="sm" fw={600}>
                    Студія схем
                </Text>
                <Text size="sm" c="var(--app-text-muted)" mt={2} mb="md">
                    Окремий MCP-сервер з тим самим токеном
                </Text>
                <Stack gap="md">
                    <CodeBlock label="Конфігурація MCP-клієнта (JSON)" value={studioJsonConfig} />
                    <CodeBlock label="Команда для Claude Code" value={studioClaudeCommand} />
                </Stack>
            </div>

            <Group justify="flex-end">
                <Button onClick={onDone}>Готово</Button>
            </Group>
        </Stack>
    );
}

/** Sunken code well with a copy button in its corner. The token itself uses the larger `secret` variant. */
function CodeBlock({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
    return (
        <div className="token-code">
            <Text size="sm" fw={600} mb={6}>
                {label}
            </Text>
            <div className={`token-code-well${secret ? " is-secret" : ""}`}>
                <pre className="token-code-text">{value}</pre>
                <CopyButton value={value} timeout={1500}>
                    {({ copied, copy }) => (
                        <Button
                            size="compact-xs"
                            variant={copied ? "light" : "default"}
                            color={copied ? "green" : "gray"}
                            className="token-code-copy"
                            onClick={copy}
                            leftSection={copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                        >
                            {copied ? "Скопійовано" : "Копіювати"}
                        </Button>
                    )}
                </CopyButton>
            </div>
        </div>
    );
}

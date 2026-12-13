import { useState } from "react";
import { Badge, Button, Code, Group, Modal, Stack, Table, Text, Tooltip } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconPlus } from "@tabler/icons-react";
import { api, type AgentDto, type TokenDto } from "../../api";
import { MCP_TOOLS } from "../../mcpTools";
import { atLeast, LEVEL_LABELS } from "../../levels";
import { formatDate, formatDateTime, formatRelative, pluralUk } from "../../format";
import { useAsync } from "../../hooks";
import { notifyError, notifySuccess } from "../../notify";
import { ConfirmModal, EmptyState, ErrorAlert, LoadingLines } from "../Common";
import { TokenCreateModal } from "./TokenCreateModal";
import type { Level } from "../../api";

interface AgentTokensModalProps {
    agent: AgentDto;
    onClose: () => void;
}

export function AgentTokensModal({ agent, onClose }: AgentTokensModalProps) {
    const tokens = useAsync(() => api.listTokens(agent.id), [agent.id]);
    const spaces = useAsync(() => api.listSpaces(), []);
    const [createOpened, createHandlers] = useDisclosure(false);
    const [revokeTarget, setRevokeTarget] = useState<TokenDto | null>(null);
    const [revoking, setRevoking] = useState(false);

    const spaceNames = new Map((spaces.data ?? []).map((space) => [space.id, space.name]));

    const revoke = async () => {
        if (!revokeTarget) return;
        setRevoking(true);
        try {
            await api.revokeToken(revokeTarget.id);
            notifySuccess(`Токен «${revokeTarget.name}» відкликано`);
            setRevokeTarget(null);
            tokens.reload();
        } catch (error) {
            notifyError(error, "Не вдалося відкликати токен");
        } finally {
            setRevoking(false);
        }
    };

    const list = tokens.data ?? [];

    return (
        <Modal
            opened
            onClose={onClose}
            title={`Токени агента «${agent.name}»`}
            size="xl"
            centered
            // The create dialog sits on top of this one. Closing this modal unmounts it, so Esc, a backdrop click and the
            // X wait until the create dialog is closed.
            closeOnEscape={!createOpened}
            closeOnClickOutside={!createOpened}
            withCloseButton={!createOpened}
        >
            <Stack gap="md">
                <Group justify="space-between" wrap="nowrap" align="flex-start">
                    <Text size="sm" c="var(--app-text-muted)">
                        Відкликані та прострочені токени залишаються в журналі. Повний токен показується один раз.
                    </Text>
                    <Button leftSection={<IconPlus size={16} />} onClick={createHandlers.open} style={{ flexShrink: 0 }}>
                        Новий токен
                    </Button>
                </Group>

                {tokens.error !== undefined && tokens.data === undefined ? (
                    <ErrorAlert error={tokens.error} title="Не вдалося завантажити токени" />
                ) : tokens.loading && tokens.data === undefined ? (
                    <LoadingLines rows={3} />
                ) : list.length === 0 ? (
                    <EmptyState title="Токенів ще немає" description="Створіть токен, щоб підключити агента через MCP." />
                ) : (
                    <Table.ScrollContainer minWidth={960} className="admin-surface">
                        <Table className="admin-table" verticalSpacing="sm" highlightOnHover>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>Назва</Table.Th>
                                    <Table.Th>Область</Table.Th>
                                    <Table.Th>Рівень</Table.Th>
                                    <Table.Th>Інструменти</Table.Th>
                                    <Table.Th>Дійсний до</Table.Th>
                                    <Table.Th>Останнє використання</Table.Th>
                                    <Table.Th>Статус</Table.Th>
                                    <Table.Th />
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {list.map((token) => (
                                    <Table.Tr key={token.id} opacity={token.revokedAt ? 0.55 : 1}>
                                        <Table.Td>
                                            <Text size="sm" fw={550}>
                                                {token.name}
                                            </Text>
                                            <Code fz={11}>{token.prefix}…</Code>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size="xs">{scopeSummary(token, spaceNames)}</Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size="sm">{LEVEL_LABELS[token.maxLevel]}</Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size="sm">{toolsSummary(token)}</Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Text size="sm">{token.expiresAt ? formatDate(token.expiresAt) : "безстроковий"}</Text>
                                        </Table.Td>
                                        <Table.Td>
                                            <Tooltip
                                                label={token.lastUsedAt ? formatDateTime(token.lastUsedAt) : "ще не використовувався"}
                                                withArrow
                                            >
                                                <Text size="sm" c="var(--app-text-muted)" component="span">
                                                    {token.lastUsedAt ? formatRelative(token.lastUsedAt) : "ніколи"}
                                                </Text>
                                            </Tooltip>
                                        </Table.Td>
                                        <Table.Td>
                                            <TokenStatus token={token} />
                                        </Table.Td>
                                        <Table.Td>
                                            {!token.revokedAt && (
                                                <Button
                                                    size="compact-sm"
                                                    variant="subtle"
                                                    color="red"
                                                    onClick={() => setRevokeTarget(token)}
                                                >
                                                    Відкликати
                                                </Button>
                                            )}
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </Table.ScrollContainer>
                )}
            </Stack>

            <TokenCreateModal
                opened={createOpened}
                onClose={createHandlers.close}
                agentId={agent.id}
                onCreated={() => tokens.reload()}
            />

            <ConfirmModal
                opened={revokeTarget !== null}
                title="Відкликати токен?"
                message={
                    revokeTarget
                        ? `Токен «${revokeTarget.name}» перестане працювати одразу. Агент втратить доступ, доки не отримає новий токен.`
                        : ""
                }
                confirmLabel="Відкликати"
                loading={revoking}
                onConfirm={() => void revoke()}
                onClose={() => setRevokeTarget(null)}
            />
        </Modal>
    );
}

function TokenStatus({ token }: { token: TokenDto }) {
    if (token.revokedAt) {
        return (
            <Badge color="red" variant="light">
                відкликано
            </Badge>
        );
    }
    if (token.expiresAt && new Date(token.expiresAt).getTime() < Date.now()) {
        return (
            <Badge color="orange" variant="light">
                минув
            </Badge>
        );
    }
    return (
        <Badge color="green" variant="light" size="sm">
            активний
        </Badge>
    );
}

function scopeSummary(token: TokenDto, spaceNames: Map<string, string>): string {
    const spaces =
        token.spaceIds === null
            ? "усі доступні простори"
            : token.spaceIds.map((id) => spaceNames.get(id) ?? id).join(", ") || "жодного простору";
    if (token.pageIds === null) return spaces;
    const pages = token.pageIds.length;
    return `${spaces}; ${pages} ${pluralUk(pages, "сторінка", "сторінки", "сторінок")}`;
}

function toolsSummary(token: TokenDto): string {
    const maxLevel: Level = token.maxLevel;
    const allowed = MCP_TOOLS.filter((tool) => atLeast(maxLevel, tool.level)).length;
    if (token.tools === null) return `усі за рівнем (${allowed})`;
    return `${token.tools.length} з ${allowed}`;
}

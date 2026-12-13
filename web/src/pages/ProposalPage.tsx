import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert, Anchor, Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconAlertTriangle, IconArrowBackUp, IconCheck, IconChevronLeft, IconInfoCircle, IconX } from "@tabler/icons-react";
import { api, type AcceptProposalInput, type ProposalDto } from "../api";
import { useMe } from "../components/AuthContext";
import { AppPage, ConfirmModal, ErrorAlert, LoadingLines, PageHeader, Surface } from "../components/Common";
import { AiProposalReview, useAiStatus } from "../ai";
import { useAiFeature } from "../settings/SettingsProvider";
import { ProposalChanges } from "../components/diff/ProposalChanges";
import { RichEditor } from "../components/RichEditor";
import { DiffStat, OutdatedBadge, ProposalKindBadge, ProposalStatusBadge, ProposedBy } from "../components/ProposalListItem";
import { describeError, formatDateTime, formatRelative } from "../format";
import { useAsync } from "../hooks";
import { atLeast } from "../levels";
import { isConflict, notifyError, notifySuccess } from "../notify";
import { acceptOffer, isOutdated, isTargetGone, mergeVerdict, reviewLevel } from "../proposalReview";
import { useSpaceContext } from "../components/SpaceContext";

export function ProposalPage() {
    const { proposalId = "" } = useParams();
    return <ProposalScreen key={proposalId} proposalId={proposalId} />;
}

/** Link back to the list, shown above the title. */
function BackLink() {
    return (
        <Anchor component={Link} to="/proposals" size="sm" c="var(--app-text-faint)">
            <span className="back-link">
                <IconChevronLeft size={14} stroke={1.8} />
                Усі пропозиції
            </span>
        </Anchor>
    );
}

function ProposalScreen({ proposalId }: { proposalId: string }) {
    const me = useMe();
    const proposal = useAsync(() => api.getProposal(proposalId), [proposalId]);
    const { bumpProposals } = useSpaceContext();
    const data = proposal.data;

    const level = useAsync(data ? () => reviewLevel(data, api, me.isAdmin) : null, [data?.id, data?.status]);
    const isAuthor = data?.author.type === "user" && data.author.id === me.id;
    const isOpen = data?.status === "open";
    // A failed level lookup says nothing about the user's rights. While it stays unresolved the review actions remain
    // visible, and the alert below offers a retry; hiding them would look like a missing right.
    const levelFailed = isOpen && level.error !== undefined && level.data === undefined;
    const canReview = levelFailed || (level.data ? atLeast(level.data, "edit") : false);
    const aiStatusOn = useAiStatus().enabled;
    const aiProposals = useAiFeature("featureProposals");
    const aiEnabled = aiStatusOn && aiProposals;

    const [acceptOpened, acceptHandlers] = useDisclosure(false);
    const [forceOpened, forceHandlers] = useDisclosure(false);
    const [unknownOpened, unknownHandlers] = useDisclosure(false);
    const [rejectOpened, rejectHandlers] = useDisclosure(false);
    const [withdrawOpened, withdrawHandlers] = useDisclosure(false);
    const [note, setNote] = useState("");
    const [conflict, setConflict] = useState(false);
    const [targetGone, setTargetGone] = useState(false);
    const [busy, setBusy] = useState(false);

    if (proposal.error !== undefined && data === undefined) {
        return (
            <AppPage>
                <PageHeader eyebrow={<BackLink />} title="Пропозиція" />
                <ErrorAlert error={proposal.error} title="Не вдалося завантажити пропозицію" />
            </AppPage>
        );
    }
    if (!data) {
        return (
            <AppPage>
                <PageHeader eyebrow={<BackLink />} title="Пропозиція" />
                <LoadingLines rows={6} />
            </AppPage>
        );
    }

    // Accept, reject and withdraw all change the open-proposals count in the sidebar.
    const applyUpdated = (updated: ProposalDto) => {
        proposal.setData(updated);
        bumpProposals();
        // The reply has no diff and no merge check: the proposal is read again, so "+N −M" and the highlighting come back.
        proposal.reload();
    };

    const closeAcceptDialogs = () => {
        acceptHandlers.close();
        forceHandlers.close();
        unknownHandlers.close();
        setConflict(false);
    };

    const accept = async (force: boolean) => {
        setBusy(true);
        const input: AcceptProposalInput = { note: note.trim() || undefined, force: force || undefined };
        try {
            applyUpdated(await api.acceptProposal(data.id, input));
            closeAcceptDialogs();
            setNote("");
            notifySuccess("Пропозицію прийнято");
        } catch (error) {
            if (isTargetGone(error)) {
                // Nothing can be written into a deleted page: no accept is offered any more, only the reject.
                setTargetGone(true);
                closeAcceptDialogs();
                notifyError(error, "Цільову сторінку видалено");
            } else if (isConflict(error) && !force) {
                setConflict(true);
            } else {
                notifyError(error, "Не вдалося прийняти пропозицію");
            }
        } finally {
            setBusy(false);
        }
    };

    const reject = async () => {
        setBusy(true);
        try {
            applyUpdated(await api.rejectProposal(data.id, { note: note.trim() || undefined }));
            rejectHandlers.close();
            setNote("");
            notifySuccess("Пропозицію відхилено");
        } catch (error) {
            notifyError(error, "Не вдалося відхилити пропозицію");
        } finally {
            setBusy(false);
        }
    };

    const withdraw = async () => {
        setBusy(true);
        try {
            applyUpdated(await api.withdrawProposal(data.id));
            withdrawHandlers.close();
            notifySuccess("Пропозицію відкликано");
        } catch (error) {
            notifyError(error, "Не вдалося відкликати пропозицію");
        } finally {
            setBusy(false);
        }
    };

    const isEdit = data.kind === "edit";
    const outdated = isOutdated(data);
    // The merge verdict is only meaningful for open edit proposals; mergeVerdict gives null for the rest.
    const verdict = isEdit && isOpen ? mergeVerdict(data) : null;
    const offer = acceptOffer(verdict);
    const acceptable = canReview && !targetGone;
    const baseLabel = data.baseVersion !== null ? `версії v${data.baseVersion}` : "вихідної версії";

    // Review actions: one primary (accept), reject as the default button, withdraw as a quiet text action.
    const actions: ReactNode =
        isOpen && (canReview || isAuthor) ? (
            <div className="proposal-review-actions">
                {acceptable && offer === "forceConflict" && (
                    <Button leftSection={<IconCheck size={16} />} color="orange" onClick={forceHandlers.open}>
                        Прийняти примусово
                    </Button>
                )}
                {acceptable && offer === "confirmUnknown" && (
                    <Button leftSection={<IconCheck size={16} />} color="orange" onClick={unknownHandlers.open}>
                        Прийняти все одно
                    </Button>
                )}
                {acceptable && offer === "plain" && (
                    <Button leftSection={<IconCheck size={16} />} onClick={acceptHandlers.open}>
                        Прийняти
                    </Button>
                )}
                {canReview && (
                    <Button variant="default" leftSection={<IconX size={16} />} onClick={rejectHandlers.open}>
                        Відхилити
                    </Button>
                )}
                {isAuthor && (
                    <Button
                        variant="subtle"
                        color="gray"
                        leftSection={<IconArrowBackUp size={16} />}
                        onClick={withdrawHandlers.open}
                    >
                        Відкликати
                    </Button>
                )}
            </div>
        ) : undefined;

    return (
        <AppPage>
            <PageHeader
                eyebrow={<BackLink />}
                title={data.title || "Без назви"}
                actions={actions}
                description={
                    <Stack gap={8}>
                        <Group gap="xs" wrap="wrap">
                            <ProposalStatusBadge status={data.status} />
                            <ProposalKindBadge kind={data.kind} />
                            <OutdatedBadge proposal={data} />
                        </Group>
                        <div className="header-meta" style={{ marginTop: 0 }}>
                            <ProposedBy author={data.author} />
                            <span className="meta-dot">{formatRelative(data.createdAt)}</span>
                            {data.diff && (
                                <span className="meta-dot">
                                    <DiffStat diff={data.diff} />
                                </span>
                            )}
                            {data.kind === "edit" && data.pageId && (
                                <span className="meta-dot">
                                    <Anchor component={Link} to={`/p/${data.pageId}`} size="sm">
                                        Перейти до сторінки
                                    </Anchor>
                                </span>
                            )}
                            {data.resultPageId && (
                                <span className="meta-dot">
                                    <Anchor component={Link} to={`/p/${data.resultPageId}`} size="sm">
                                        Результуюча сторінка
                                    </Anchor>
                                </span>
                            )}
                        </div>
                    </Stack>
                }
            />

            <Stack gap="lg">
                {levelFailed && (
                    <Alert color="orange" variant="light" icon={<IconAlertTriangle size={18} />}>
                        <Group justify="space-between" wrap="nowrap" gap="sm">
                            <Text size="sm">Не вдалося перевірити ваш доступ до пропозиції: {describeError(level.error)}</Text>
                            <Button size="xs" variant="light" color="orange" onClick={() => level.reload()}>
                                Повторити
                            </Button>
                        </Group>
                    </Alert>
                )}
                {targetGone && (
                    <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />}>
                        Цільову сторінку видалено. Прийняти пропозицію не можна, її можна лише відхилити.
                    </Alert>
                )}
                {verdict === "clean" && outdated && !targetGone && (
                    <Alert color="blue" variant="light" icon={<IconInfoCircle size={18} />}>
                        Сторінку змінили після пропозиції, але зміни не перетинаються — при прийнятті їх буде злито автоматично.
                    </Alert>
                )}
                {verdict === "conflict" && !targetGone && (
                    <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />}>
                        Зміни перетинаються з новішою версією сторінки. Прийняття замінить текст поточної версії.
                    </Alert>
                )}
                {verdict === "unknown" && !targetGone && (
                    <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />}>
                        Не вдалося автоматично перевірити злиття з поточною версією сторінки. Перевірте відмінності перед
                        прийняттям: прийняття без перевірки може замінити чужі правки на сторінці.
                    </Alert>
                )}
                {isOpen && outdated && verdict === null && (
                    <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />}>
                        Сторінку змінено з v{data.baseVersion} до v{data.currentVersion}. Перевірте відмінності перед прийняттям.
                    </Alert>
                )}

                {data.rationale && (
                    <Surface title="Обґрунтування">
                        <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                            {data.rationale}
                        </Text>
                    </Surface>
                )}

                {!isOpen && (
                    <Surface title="Результат">
                        <Text size="sm">
                            {data.status === "accepted" && "Прийнято"}
                            {data.status === "rejected" && "Відхилено"}
                            {data.status === "withdrawn" && "Відкликано автором"}
                            {data.reviewedAt && ` · ${formatDateTime(data.reviewedAt)}`}
                        </Text>
                        {data.reviewNote && (
                            <Text
                                size="sm"
                                c="var(--app-text-muted)"
                                mt={6}
                                style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                            >
                                Примітка: {data.reviewNote}
                            </Text>
                        )}
                    </Surface>
                )}

                {isOpen && aiEnabled && <AiProposalReview proposalId={data.id} />}

                {isEdit ? (
                    <ProposalChanges proposal={data} baseLabel={baseLabel} />
                ) : (
                    <Surface title="Попередній перегляд нової сторінки">
                        <div className="page-body">
                            <RichEditor key={data.id} markdown={data.contentMd} editable={false} omitLeadingTitle={data.title} />
                        </div>
                    </Surface>
                )}
            </Stack>

            <Modal opened={acceptOpened} onClose={acceptHandlers.close} title="Прийняти пропозицію" centered>
                <Stack gap="md">
                    {conflict && (
                        <Alert color="orange" variant="light" icon={<IconAlertTriangle size={18} />}>
                            <Text size="sm" mb="xs">
                                Сторінку змінили після створення пропозиції. Прийняття перезапише поточний вміст.
                            </Text>
                            <Button size="xs" color="orange" variant="filled" loading={busy} onClick={() => void accept(true)}>
                                Прийняти все одно
                            </Button>
                        </Alert>
                    )}
                    <TextInput
                        label="Примітка"
                        placeholder="Необов'язково"
                        value={note}
                        onChange={(event) => setNote(event.currentTarget.value)}
                        maxLength={500}
                    />
                    <Group justify="flex-end" gap="xs">
                        <Button variant="default" onClick={acceptHandlers.close} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button loading={busy} onClick={() => void accept(false)}>
                            Прийняти
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <ConfirmModal
                opened={forceOpened}
                title="Прийняти примусово?"
                message="Зміни пропозиції перетинаються з новішою версією сторінки. Поточний текст буде замінено вмістом пропозиції."
                confirmLabel="Прийняти примусово"
                color="orange"
                loading={busy}
                onConfirm={() => void accept(true)}
                onClose={forceHandlers.close}
            />

            <ConfirmModal
                opened={unknownOpened}
                title="Прийняти, не перевіривши злиття?"
                message="Злиття з поточною версією не вдалося перевірити. Якщо його не вийде виконати, текст сторінки буде замінено вмістом пропозиції, і чужі правки на сторінці можуть бути втрачені."
                confirmLabel="Прийняти все одно"
                color="orange"
                loading={busy}
                onConfirm={() => void accept(true)}
                onClose={unknownHandlers.close}
            />

            <Modal opened={rejectOpened} onClose={rejectHandlers.close} title="Відхилити пропозицію" centered>
                <Stack gap="md">
                    <TextInput
                        label="Причина"
                        placeholder="Необов'язково, але корисно для автора"
                        value={note}
                        onChange={(event) => setNote(event.currentTarget.value)}
                        maxLength={500}
                    />
                    <Group justify="flex-end" gap="xs">
                        <Button variant="default" onClick={rejectHandlers.close} disabled={busy}>
                            Скасувати
                        </Button>
                        <Button color="red" loading={busy} onClick={() => void reject()}>
                            Відхилити
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <ConfirmModal
                opened={withdrawOpened}
                title="Відкликати пропозицію?"
                message="Пропозицію буде закрито без змін сторінки. Це можна зробити лише з боку автора."
                confirmLabel="Відкликати"
                color="gray"
                loading={busy}
                onConfirm={() => void withdraw()}
                onClose={withdrawHandlers.close}
            />
        </AppPage>
    );
}

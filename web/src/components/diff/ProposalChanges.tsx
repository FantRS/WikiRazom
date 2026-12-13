import { useMemo, useState, type ReactNode } from "react";
import { Alert, Tabs, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { api, type ProposalDto } from "../../api";
import { useAsync } from "../../hooks";
import { LoadingLines, Surface } from "../Common";
import { DiffView } from "../DiffView";
import { ChangedPreview } from "./ChangedPreview";
import { isLargeDiff } from "./diffLimits";
import { LazyMarkdownDiff } from "./LazyMarkdownDiff";

interface ProposalChangesProps {
    /** An edit proposal from getProposal (carries the server diff, or null when the server could not compare the texts). */
    proposal: ProposalDto;
    /** Caption of the base version, for example "версії v3". */
    baseLabel: string;
}

/**
 * "Що змінив автор" of an edit proposal: the change against the base version, and the rendered new version.
 * The base text is loaded by revision; while it loads, or when it is unavailable, the server line diff is shown.
 * Without a server diff the texts are compared here, if they are small enough, and otherwise the change is not shown.
 */
export function ProposalChanges({ proposal, baseLabel }: ProposalChangesProps) {
    const { id, pageId, baseVersion } = proposal;
    const base = useAsync(
        pageId !== null && baseVersion !== null ? () => api.getRevision(pageId, baseVersion) : null,
        [id, pageId, baseVersion],
    );
    const serverLines = proposal.diff ?? null;
    const addedLines = useMemo(
        () => (serverLines ?? []).filter((line) => line.op === "add").map((line) => line.text),
        [serverLines],
    );
    const [tab, setTab] = useState<string | null>("changes");

    const baseText = base.data?.contentMd;
    let changes: ReactNode;
    if (pageId === null || baseVersion === null || base.error !== undefined || (base.data && baseText === undefined)) {
        changes = serverLines ? <DiffView lines={serverLines} /> : <NotCompared />;
    } else if (baseText !== undefined) {
        if (serverLines) {
            changes = (
                <LazyMarkdownDiff
                    oldText={baseText}
                    newText={proposal.contentMd}
                    oldLabel={`v${baseVersion}`}
                    newLabel="Пропозиція"
                    loadFallback={async () => serverLines}
                />
            );
        } else if (isLargeDiff(baseText, proposal.contentMd)) {
            changes = <NotCompared />;
        } else {
            changes = (
                <LazyMarkdownDiff oldText={baseText} newText={proposal.contentMd} oldLabel={`v${baseVersion}`} newLabel="Пропозиція" />
            );
        }
    } else {
        changes = <LoadingLines rows={4} />;
    }

    return (
        <Surface
            title="Що змінив автор"
            action={<Text size="xs" c="var(--app-text-faint)">відносно {baseLabel}</Text>}
        >
            <Tabs value={tab} onChange={setTab}>
                <Tabs.List>
                    <Tabs.Tab value="changes">Зміни</Tabs.Tab>
                    <Tabs.Tab value="preview">Попередній перегляд</Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="changes" pt="md">
                    {changes}
                </Tabs.Panel>
                <Tabs.Panel value="preview" pt="md">
                    <ChangedPreview markdown={proposal.contentMd} title={proposal.title} addedLines={addedLines} />
                </Tabs.Panel>
            </Tabs>
        </Surface>
    );
}

/** The change cannot be compared: the server gave up on the size, and the texts are too large to compare here. */
function NotCompared() {
    return (
        <Alert color="yellow" variant="light" icon={<IconInfoCircle size={18} />}>
            Зміни завеликі для порівняння на сервері. Нову версію можна переглянути у вкладці «Попередній перегляд».
        </Alert>
    );
}

import { IconGitPullRequest } from "@tabler/icons-react";
import { api } from "../api";
import { useAsync } from "../hooks";
import { EmptyState, ErrorAlert, LoadingLines, Surface } from "./Common";
import { ProposalListItem } from "./ProposalListItem";

/** Open proposals targeting this page. */
export function PageProposalsTab({ pageId, version }: { pageId: string; version: number }) {
    // Every open proposal of the page, all pages followed: a tab does not stop at the first 50 rows.
    const proposals = useAsync(() => api.listAllProposals({ pageId, status: "open", limit: 200 }), [pageId, version]);

    if (proposals.error !== undefined && proposals.data === undefined) {
        return <ErrorAlert error={proposals.error} title="Не вдалося завантажити пропозиції" />;
    }
    if (proposals.loading && proposals.data === undefined) return <LoadingLines rows={2} />;
    const list = proposals.data ?? [];
    if (list.length === 0) {
        return <EmptyState title="Відкритих пропозицій немає" icon={<IconGitPullRequest size={24} stroke={1.7} />} />;
    }

    return (
        <Surface flush className="page-proposals">
            {list.map((proposal) => (
                <ProposalListItem key={proposal.id} proposal={proposal} />
            ))}
        </Surface>
    );
}

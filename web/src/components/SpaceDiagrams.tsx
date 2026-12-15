import { useText } from "../settings/SettingsProvider";
import type { ReactNode } from "react";
import { Button } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IconChevronRight, IconPlus, IconSchema } from "@tabler/icons-react";
import { api, ApiError, type DiagramDto } from "../api";
import { pluralUk } from "../format";
import { useAsync } from "../hooks";
import { CreateDiagramModal } from "./CreateDiagramModal";
import { ErrorAlert, Surface } from "./Common";
import { CompactRow, CompactRowsSkeleton, QuietEmpty } from "./home/PageRow";
import { useSpaceContext } from "./SpaceContext";

/** "Схеми" block of a space page: diagrams of the studio linked to this space, as compact rows. */
export function SpaceDiagrams({ spaceId, canCreate }: { spaceId: string; canCreate: boolean }) {
    const ui=useText();
    const { diagramRev, bumpDiagrams } = useSpaceContext();
    const diagrams = useAsync(() => api.listDiagrams(spaceId), [spaceId, diagramRev]);
    const [createOpened, createHandlers] = useDisclosure(false);
    const list = diagrams.data ?? [];
    const studioOff = diagrams.error instanceof ApiError && diagrams.error.status === 503;
    const showCreate = canCreate && !studioOff;

    let content: ReactNode;
    if (studioOff) {
        content = <QuietEmpty icon={<IconSchema size={16} stroke={1.6} />}>Студія схем вимкнена на цьому сервері.</QuietEmpty>;
    } else if (diagrams.error !== undefined && diagrams.data === undefined) {
        content = (
            <div className="home-pad">
                <ErrorAlert error={diagrams.error} title="Не вдалося завантажити схеми" />
            </div>
        );
    } else if (diagrams.data === undefined) {
        content = <CompactRowsSkeleton rows={2} />;
    } else if (list.length === 0) {
        content = (
            <div className="home-empty-row">
                <div className="home-empty-row-text">
                    <span className="home-empty-row-title">Схем ще немає</span>
                    <span className="home-empty-row-hint">Блок-схеми процесів зі Студії схем</span>
                </div>
                {showCreate && (
                    <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={createHandlers.open}>
                        Нова схема
                    </Button>
                )}
            </div>
        );
    } else {
        content = (
            <div className="home-rows">
                {list.map((diagram) => (
                    <DiagramRow key={diagram.id} diagram={diagram} />
                ))}
            </div>
        );
    }

    return (
        <>
            <Surface
                title={<h2 className="home-block-title">{ui("Схеми","Diagrams")}</h2>}
                action={
                    showCreate && list.length > 0 ? (
                        <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={createHandlers.open}>
                            Нова схема
                        </Button>
                    ) : undefined
                }
                flush
            >
                {content}
            </Surface>

            {showCreate && (
                <CreateDiagramModal
                    opened={createOpened}
                    onClose={createHandlers.close}
                    spaceId={spaceId}
                    onCreated={() => bumpDiagrams()}
                />
            )}
        </>
    );
}

/** A diagram row; the whole row opens the diagram in the studio. */
function DiagramRow({ diagram }: { diagram: DiagramDto }) {
    return (
        <CompactRow
            href={diagram.url} sameTab
            ariaLabel={`Відкрити схему «${diagram.name}» у Студії схем`}
            icon={<IconSchema size={16} stroke={1.6} />}
            title={diagram.name}
            meta={`${diagram.nodeCount} ${pluralUk(diagram.nodeCount, "блок", "блоки", "блоків")}`}
            end={<IconChevronRight size={14} stroke={1.6} className="studio-row-arrow" aria-hidden />}
        />
    );
}

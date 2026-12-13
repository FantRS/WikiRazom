/*
 * Tools on a chart card: full screen, PNG and CSV. On desktop they show on hover or focus; touch screens keep them visible
 * (charts.css). The buttons are icon-only, so each one has an aria-label and a tooltip with the same words.
 */
import { useState, type RefObject } from "react";
import { ActionIcon, Tooltip } from "@mantine/core";
import { IconArrowsMaximize, IconFileTypeCsv, IconPhoto } from "@tabler/icons-react";
import type { ChartSpec } from "./chartSpec";
import { csvFileName, downloadCsv, localDayStamp } from "../components/table/csv";
import { notifyError } from "../notify";
import { chartCsv, chartFileBase, chartPngBlob, downloadBlob } from "./charts/chartExport";

export interface ChartToolsProps {
    spec: ChartSpec;
    /** The figure that holds the chart, read when a PNG is made. */
    figureRef: RefObject<HTMLElement | null>;
    /** Without it the full screen button is left out (inside the full screen view itself). */
    onFullscreen?: () => void;
}

export function ChartTools({ spec, figureRef, onFullscreen }: ChartToolsProps) {
    const [saving, setSaving] = useState(false);
    const base = chartFileBase(spec);

    const savePng = async () => {
        const figure = figureRef.current;
        if (!figure || saving) return;
        setSaving(true);
        try {
            downloadBlob(`${base}-${localDayStamp()}.png`, await chartPngBlob(figure, spec));
        } catch (error) {
            notifyError(error, "Не вдалося зберегти PNG");
        } finally {
            setSaving(false);
        }
    };

    const saveCsv = () => {
        downloadCsv(csvFileName(base, localDayStamp(), false), chartCsv(spec));
    };

    return (
        <div className="editor-chart-tools" role="group" aria-label="Дії з графіком">
            {onFullscreen && (
                <Tooltip label="На весь екран" position="bottom" withArrow>
                    <ActionIcon variant="subtle" color="gray" size="sm" aria-label="На весь екран" onClick={onFullscreen}>
                        <IconArrowsMaximize size={16} />
                    </ActionIcon>
                </Tooltip>
            )}
            <Tooltip label="Завантажити PNG" position="bottom" withArrow>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Завантажити PNG" loading={saving} onClick={savePng}>
                    <IconPhoto size={16} />
                </ActionIcon>
            </Tooltip>
            <Tooltip label="Завантажити CSV" position="bottom" withArrow>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Завантажити CSV" onClick={saveCsv}>
                    <IconFileTypeCsv size={16} />
                </ActionIcon>
            </Tooltip>
        </div>
    );
}

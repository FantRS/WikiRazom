/*
 * Chart block view: a figure with the title and unit, the chart itself, the one legend every type shares, a visually
 * hidden table with the same numbers, and on a card the tools (full screen, PNG, CSV). The chart is drawn by
 * ./charts/ChartRenderer, which is loaded on first use, so the chart library is a separate chunk that only pages with a
 * chart download.
 */
import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from "react";
import { Modal } from "@mantine/core";
import { CHART_HEIGHT_DEFAULT, CHART_TYPE_NAMES, describeChartSpec, type ChartSpec } from "./chartSpec";
import { ChartLegend } from "./charts/ChartLegend";
import { formatValue, lastValue, legendFor, tableHeader } from "./charts/chartModel";
import { ChartTools } from "./ChartTools";
// Ships with the editor chunk, like editor.css: the login screen does not wait for it.
import "../styles/charts.css";

const ChartRenderer = lazy(() => import("./charts/ChartRenderer"));

const FALLBACK_WIDTH = 640;
const MIN_WIDTH = 280;
/** A sparkline is a strip of fixed height; spec.height does not apply to it. */
const SPARKLINE_HEIGHT = 56;
/** Full screen: the chart gets the viewport less the modal header, the head and the legend around it. */
const FULLSCREEN_RESERVE = 240;
const FULLSCREEN_MIN_HEIGHT = 280;

/** Width of the element, kept up to date with a ResizeObserver. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
    const [width, setWidth] = useState(FALLBACK_WIDTH);
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        const update = () => setWidth(Math.max(MIN_WIDTH, Math.floor(element.clientWidth)));
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}

/** Height of the drawing area: the spec's height, or the fallback, clamped by the parser. */
export function chartHeight(spec: ChartSpec, fallback: number = CHART_HEIGHT_DEFAULT): number {
    if (spec.type === "sparkline") return SPARKLINE_HEIGHT;
    return spec.height ?? fallback;
}

export interface ChartViewProps {
    spec: ChartSpec;
    /** Extra class for the figure. */
    className?: string;
    /** Height of the drawing area in px when the spec has none. */
    fallbackHeight?: number;
    /** Height of the drawing area in px, used instead of the spec's height (the full screen view). */
    height?: number;
    /** The PNG and CSV buttons, and the full screen button (see zoomable). Off in the editor's preview. */
    tools?: boolean;
    /** Off inside the full screen view: the chart there has no full screen button of its own. */
    zoomable?: boolean;
}

/** Renders one chart from its spec. Responsive: the width follows the container. */
export function ChartView({ spec, className, fallbackHeight = CHART_HEIGHT_DEFAULT, height: heightOverride, tools = true, zoomable = true }: ChartViewProps) {
    const plotRef = useRef<HTMLDivElement>(null);
    const figureRef = useRef<HTMLElement>(null);
    const [fullscreen, setFullscreen] = useState(false);
    const [fullHeight, setFullHeight] = useState(FULLSCREEN_MIN_HEIGHT);
    const width = useElementWidth(plotRef);
    const height = heightOverride ?? chartHeight(spec, fallbackHeight);
    const summary = describeChartSpec(spec);
    const last = spec.type === "sparkline" ? lastValue(spec) : null;
    const legend = legendFor(spec, width);
    const series = spec.series;
    const classes = [`editor-chart editor-chart-${spec.type}`, tools ? "has-tools" : "", className ?? ""].filter(Boolean).join(" ");

    const openFullscreen = () => {
        setFullHeight(Math.max(FULLSCREEN_MIN_HEIGHT, Math.round(window.innerHeight - FULLSCREEN_RESERVE)));
        setFullscreen(true);
    };

    const figure = (
        <figure ref={figureRef} className={classes} data-chart-type={spec.type}>
            {tools && <ChartTools spec={spec} figureRef={figureRef} onFullscreen={zoomable ? openFullscreen : undefined} />}
            {(spec.title || spec.unit || last !== null) && (
                <figcaption className="editor-chart-head">
                    {spec.title && <span className="editor-chart-title">{spec.title}</span>}
                    {spec.unit && <span className="editor-chart-unit">{spec.title ? ` · ${spec.unit}` : spec.unit}</span>}
                    {last !== null && <span className="editor-chart-last">{`Останнє: ${formatValue(last, spec.unit)}`}</span>}
                </figcaption>
            )}

            <div ref={plotRef} className="editor-chart-plot" role="img" aria-label={summary}>
                <div className="editor-chart-canvas" aria-hidden="true" style={{ minHeight: height }}>
                    <Suspense fallback={<div className="editor-chart-loading" style={{ height }} />}>
                        <ChartRenderer spec={spec} width={width} height={height} />
                    </Suspense>
                </div>
            </div>

            {legend && <ChartLegend items={legend.items} scale={legend.scale} />}

            <table className="editor-chart-sr">
                <caption>{`${CHART_TYPE_NAMES[spec.type]}: дані`}</caption>
                <thead>
                    <tr>
                        <th scope="col">{tableHeader(spec.type)}</th>
                        {series.map((item, index) => (
                            <th key={index} scope="col">
                                {item.name}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {spec.labels.map((label, index) => (
                        <tr key={`${label}-${index}`}>
                            <th scope="row">{label}</th>
                            {series.map((item, seriesIndex) => (
                                <td key={seriesIndex}>{formatValue(item.values[index] ?? null, spec.unit)}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </figure>
    );

    if (!tools || !zoomable) return figure;
    return (
        <>
            {figure}
            <Modal
                opened={fullscreen}
                onClose={() => setFullscreen(false)}
                fullScreen
                title={CHART_TYPE_NAMES[spec.type]}
                closeButtonProps={{ "aria-label": "Закрити" }}
            >
                <ChartView spec={spec} zoomable={false} height={fullHeight} />
            </Modal>
        </>
    );
}

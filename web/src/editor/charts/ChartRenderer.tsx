/*
 * Chart renderer on @mantine/charts (recharts underneath). ChartView loads this module lazily, so the chart library is a
 * separate chunk that a page only downloads when it has a chart. The chart stylesheet is imported here, with the code
 * that needs it. Legends are not drawn here: ChartView shows one legend for every type (charts/ChartLegend.tsx).
 */
import "@mantine/charts/styles.css";
import { AreaChart, BarChart, BubbleChart, CompositeChart, DonutChart, MatrixChart, PieChart, RadarChart, ScatterChart, Sparkline } from "@mantine/charts";
import type { ChartSpec } from "../chartSpec";
import {
    bubbleRows,
    categoryRows,
    compositeAxes,
    cssColor,
    formatNumber,
    formatPercent,
    formatValue,
    funnelRows,
    funnelStages,
    FUNNEL_WIDE_MIN,
    HEAT_COLORS,
    heatmapCells,
    numbersOf,
    roundCells,
    scatterSeries,
    scatterX,
    seriesColor,
    seriesKey,
    seriesUnit,
    stackTotals,
    valueScale,
    type ValueScale,
} from "./chartModel";
import { formatCompactNumber } from "./format";

export interface ChartRendererProps {
    spec: ChartSpec;
    /** Width of the container in px. The round, funnel and matrix charts are drawn to it; the others follow the container. */
    width: number;
    /** Height of the drawing area in px, already resolved from spec.height and the default. */
    height: number;
}

/** Class for the tooltip card; the look is in editor.css (chart section). */
const tooltipClasses = { tooltip: "editor-chart-tip" };
/** Grid lines and text of every cartesian and radar chart, the same in both colour schemes. */
const chartTone = { gridColor: "var(--app-border)", textColor: "var(--app-text-faint)" };
/** Cartesian charts: dashed horizontal grid, and no tick marks on the axes. */
const cartesianChrome = { ...chartTone, strokeDasharray: "3 3", tickLine: "none" as const };
/** Lines and areas: a thin solid guide at the cursor instead of the default dashed one. */
const lineChrome = { ...cartesianChrome, tooltipProps: { cursor: { stroke: "var(--app-border-strong)", strokeWidth: 1 } } };
/** Fill under lines and areas: the series colour fades out from this opacity at the top. */
const FILL_OPACITY = 0.22;
/** Dots exist for the hover only: the resting dot is invisible, the active dot is a small ring. */
const RESTING_DOT = { r: 0, strokeWidth: 0 };
const ACTIVE_DOT = { r: 4, strokeWidth: 2, fill: "var(--app-surface)" };
/** Columns round their outer ends (top for columns, right for horizontal bars). Stacked bars stay square. */
const COLUMN_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
const BAR_RADIUS: [number, number, number, number] = [0, 4, 4, 0];
const MAX_BAR_WIDTH = 40;
const SPARKLINE_HEIGHT = 56;

const unitSuffix = (spec: ChartSpec) => (spec.unit ? ` ${spec.unit}` : undefined);
const seriesList = (spec: ChartSpec) => spec.series.map((item, index) => ({ name: seriesKey(index), label: item.name, color: seriesColor(item, index) }));
const stackType = (spec: ChartSpec) => (spec.percent ? "percent" : spec.stacked ? "stacked" : "default");
const curveOf = (spec: ChartSpec) => spec.curve ?? "linear";
const referenceLines = (spec: ChartSpec) => spec.referenceLines?.map((line) => ({ y: line.y, label: line.label, strokeDasharray: "4 4" }));

/** Axis props for a value axis: the nice ticks, the domain, and plain Ukrainian numbers (with the unit when given). */
function scaleProps(scale: ValueScale, unit?: string) {
    return {
        unit: undefined,
        domain: scale.domain,
        ticks: scale.ticks,
        tickFormatter: (value: number) => (unit ? `${formatCompactNumber(value)} ${unit}` : formatCompactNumber(value)),
    };
}

/** Scale of a value axis from the spec's yMin and yMax; includeZero keeps the zero baseline of bars and stacks. */
function scaleOf(spec: ChartSpec, values: number[], includeZero: boolean) {
    return valueScale(values, { includeZero, yMin: spec.yMin, yMax: spec.yMax });
}

function BarView({ spec, height }: { spec: ChartSpec; height: number }) {
    const horizontal = Boolean(spec.horizontal);
    const stacked = Boolean(spec.percent || spec.stacked);
    const scale = spec.percent ? null : scaleOf(spec, stacked ? stackTotals(spec) : spec.series.flatMap((item) => numbersOf(item.values)), true);
    const valueAxis = scale ? scaleProps(scale) : { unit: undefined };
    const longest = Math.max(0, ...spec.labels.map((label) => label.length));
    const categoryWidth = Math.min(180, Math.max(56, longest * 7 + 14));
    return (
        <BarChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={categoryRows(spec)}
            dataKey="label"
            series={seriesList(spec)}
            type={stackType(spec)}
            orientation={horizontal ? "vertical" : "horizontal"}
            gridAxis={horizontal ? "y" : "x"}
            withLegend={false}
            barProps={stacked ? undefined : { radius: horizontal ? BAR_RADIUS : COLUMN_RADIUS }}
            maxBarWidth={MAX_BAR_WIDTH}
            cursorFill="var(--app-hover)"
            withBarValueLabel={Boolean(spec.showValues) && !stacked}
            valueLabelProps={{ formatter: (value) => formatNumber(Number(value)) }}
            valueFormatter={formatNumber}
            unit={unitSuffix(spec)}
            referenceLines={referenceLines(spec)}
            yAxisProps={horizontal ? { unit: undefined, width: categoryWidth } : valueAxis}
            xAxisProps={horizontal ? valueAxis : undefined}
            {...cartesianChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

function LineView({ spec, height }: { spec: ChartSpec; height: number }) {
    const scale = scaleOf(spec, spec.series.flatMap((item) => numbersOf(item.values)), false);
    return (
        <AreaChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={categoryRows(spec)}
            dataKey="label"
            series={seriesList(spec)}
            curveType={curveOf(spec)}
            withGradient
            fillOpacity={FILL_OPACITY}
            connectNulls
            strokeWidth={2}
            withDots
            dotProps={RESTING_DOT}
            activeDotProps={ACTIVE_DOT}
            withPointLabels={Boolean(spec.showValues)}
            withLegend={false}
            valueFormatter={formatNumber}
            unit={unitSuffix(spec)}
            referenceLines={referenceLines(spec)}
            yAxisProps={scaleProps(scale)}
            {...lineChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

function AreaView({ spec, height }: { spec: ChartSpec; height: number }) {
    const stacked = Boolean(spec.stacked) && !spec.percent;
    const scale = spec.percent ? null : scaleOf(spec, stacked ? stackTotals(spec) : spec.series.flatMap((item) => numbersOf(item.values)), stacked);
    return (
        <AreaChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={categoryRows(spec)}
            dataKey="label"
            series={seriesList(spec)}
            type={stackType(spec)}
            curveType={curveOf(spec)}
            withGradient
            fillOpacity={FILL_OPACITY}
            withDots
            dotProps={RESTING_DOT}
            activeDotProps={ACTIVE_DOT}
            withPointLabels={Boolean(spec.showValues)}
            withLegend={false}
            valueFormatter={formatNumber}
            unit={unitSuffix(spec)}
            referenceLines={referenceLines(spec)}
            yAxisProps={scale ? scaleProps(scale) : { unit: undefined }}
            {...lineChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

/**
 * Composite: bars or areas and lines on one value axis, except a series on the right axis (its own scale and unit).
 * Labels carry the unit of each series, so the tooltip names it, and the chart-wide unit is not appended.
 */
function CompositeView({ spec, height }: { spec: ChartSpec; height: number }) {
    const axes = compositeAxes(spec);
    const kinds = spec.series.map((item) => item.type ?? "bar");
    const leftIndexes = spec.series.flatMap((_, index) => (axes[index] === "left" ? [index] : []));
    const rightIndexes = spec.series.flatMap((_, index) => (axes[index] === "right" ? [index] : []));
    const leftScale = scaleOf(
        spec,
        leftIndexes.flatMap((index) => numbersOf(spec.series[index].values)),
        leftIndexes.some((index) => kinds[index] === "bar"),
    );
    const rightUnit = rightIndexes.map((index) => seriesUnit(spec.series[index], spec)).find((unit) => unit !== undefined);
    const rightScale = rightIndexes.length
        ? valueScale(
              rightIndexes.flatMap((index) => numbersOf(spec.series[index].values)),
              { includeZero: rightIndexes.some((index) => kinds[index] === "bar") },
          )
        : null;
    const rightLongest = rightScale ? Math.max(0, ...rightScale.ticks.map((tick) => formatNumber(tick).length + (rightUnit ? rightUnit.length + 1 : 0))) : 0;
    const series = spec.series.map((item, index) => {
        const unit = seriesUnit(item, spec);
        return {
            name: seriesKey(index),
            label: unit ? `${item.name}, ${unit}` : item.name,
            color: seriesColor(item, index),
            type: kinds[index],
            ...(axes[index] === "right" ? { yAxisId: "right" } : {}),
        };
    });
    return (
        <CompositeChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={categoryRows(spec)}
            dataKey="label"
            series={series}
            curveType={curveOf(spec)}
            withPointLabels={Boolean(spec.showValues)}
            barProps={{ radius: COLUMN_RADIUS }}
            withBarValueLabel={Boolean(spec.showValues)}
            withLegend={false}
            valueFormatter={formatNumber}
            referenceLines={referenceLines(spec)}
            yAxisProps={scaleProps(leftScale)}
            withRightYAxis={rightScale !== null}
            rightYAxisProps={rightScale ? { ...scaleProps(rightScale, rightUnit), width: Math.min(140, Math.max(48, rightLongest * 7 + 16)) } : undefined}
            {...cartesianChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

function ScatterView({ spec, height }: { spec: ChartSpec; height: number }) {
    const xScale = valueScale(scatterX(spec.labels), { includeZero: false });
    const yScale = scaleOf(
        spec,
        spec.series.flatMap((item) => numbersOf(item.values)),
        false,
    );
    return (
        <ScatterChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={scatterSeries(spec)}
            dataKey={{ x: "x", y: "y" }}
            valueFormatter={{ x: formatNumber, y: (value: number) => formatValue(value, spec.unit) }}
            withLegend={false}
            referenceLines={referenceLines(spec)}
            xAxisProps={{ domain: xScale.domain, ticks: xScale.ticks, tickFormatter: (value: number) => formatNumber(value) }}
            yAxisProps={scaleProps(yScale)}
            {...cartesianChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

function BubbleView({ spec, height }: { spec: ChartSpec; height: number }) {
    const rows = bubbleRows(spec);
    const xScale = valueScale(
        rows.map((row) => row.x),
        { includeZero: false },
    );
    const yScale = scaleOf(
        spec,
        rows.map((row) => row.y),
        false,
    );
    return (
        <BubbleChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={rows}
            dataKey={{ x: "x", y: "y", z: "z" }}
            range={[60, 420]}
            color={seriesColor(spec.series[0] ?? {}, 0)}
            label={spec.series[0]?.name}
            valueFormatter={formatNumber}
            xAxisProps={{ domain: xScale.domain, ticks: xScale.ticks, tickFormatter: (value: number) => formatNumber(value) }}
            yAxisProps={scaleProps(yScale)}
            {...cartesianChrome}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

/** Radar: the axes carry their names, so the radius numbers are left out; the grid is the border colour. */
function RadarView({ spec, height }: { spec: ChartSpec; height: number }) {
    return (
        <RadarChart
            className="editor-chart-mantine"
            h={height}
            w="100%"
            data={categoryRows(spec)}
            dataKey="label"
            series={seriesList(spec)}
            withLegend={false}
            withPolarRadiusAxis={false}
            withDots
            gridColor={chartTone.gridColor}
            textColor={chartTone.textColor}
            classNames={tooltipClasses}
            accessibilityLayer={false}
        />
    );
}

/** Pie and donut: a square that fits the container and the height. Segment labels are off; the legend carries value and share. */
function RoundView({ spec, width, height }: { spec: ChartSpec; width: number; height: number }) {
    const { cells, total } = roundCells(spec);
    const data = cells.map((cell) => ({ name: cell.name, value: cell.value, color: cell.color }));
    const format = (value: number) => formatValue(value, spec.unit);
    const size = Math.max(160, Math.min(height, width) - 8);
    if (spec.type === "pie") {
        return (
            <div className="editor-chart-round">
                <PieChart
                    className="editor-chart-mantine"
                    size={size}
                    data={data}
                    withLabels={false}
                    valueFormatter={format}
                    withTooltip
                    withLegend={false}
                    classNames={tooltipClasses}
                    accessibilityLayer={false}
                />
            </div>
        );
    }
    return (
        <div className="editor-chart-round">
            <div className="editor-chart-donut" style={{ width: size, height: size }}>
                <DonutChart
                    className="editor-chart-mantine"
                    size={size}
                    thickness={Math.max(12, Math.round(size * 0.2))}
                    data={data}
                    withLabels={false}
                    valueFormatter={format}
                    withTooltip
                    withLegend={false}
                    classNames={tooltipClasses}
                    accessibilityLayer={false}
                />
                <div className="editor-chart-donut-centre" aria-hidden="true">
                    <span className="editor-chart-donut-total">{formatNumber(total)}</span>
                    {spec.unit && <span className="editor-chart-donut-unit">{spec.unit}</span>}
                    <span className="editor-chart-donut-caption">усього</span>
                </div>
            </div>
        </div>
    );
}

/**
 * Funnel: stacked trapezoids drawn from the stage geometry (funnelRows), so the names and values can sit beside each
 * stage in 12.5px text. Wide funnels take 60% of the width; narrow ones show the list in the legend instead.
 */
function FunnelView({ spec, width, height }: { spec: ChartSpec; width: number; height: number }) {
    const stages = funnelStages(spec);
    const wide = width >= FUNNEL_WIDE_MIN;
    const rows = funnelRows(stages, width, height, wide);
    return (
        <div className={`editor-chart-funnel${wide ? " is-wide" : ""}`} style={{ width, height }}>
            <svg className="editor-chart-funnel-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
                {rows.map((row) => (
                    <path key={row.index} d={row.d} style={{ fill: cssColor(stages[row.index].color) }} />
                ))}
            </svg>
            {wide &&
                rows.map((row) => {
                    const stage = stages[row.index];
                    return (
                        <div
                            key={row.index}
                            className="editor-chart-funnel-label"
                            style={{ left: row.labelLeft, top: row.top, height: row.height, width: row.labelWidth }}
                        >
                            <span className="editor-chart-funnel-name">{stage.name}</span>
                            <span className="editor-chart-funnel-value">{` · ${formatNumber(stage.value)}`}</span>
                            {stage.conversion !== null && <span className="editor-chart-funnel-conversion">{formatPercent(stage.conversion)}</span>}
                        </div>
                    );
                })}
        </div>
    );
}

/** Matrix of cells: the cell size follows the width and the height, so a wide table stays readable on a phone. */
function HeatmapView({ spec, width, height }: { spec: ChartSpec; width: number; height: number }) {
    const { xNames, yNames, cells } = heatmapCells(spec);
    const columns = Math.max(1, xNames.length);
    const rows = Math.max(1, yNames.length);
    const longestX = Math.max(0, ...xNames.map((name) => name.length));
    const longestY = Math.max(0, ...yNames.map((name) => name.length));
    const yLabelsWidth = Math.min(160, Math.max(40, longestY * 7 + 12));
    const rotated = longestX > 6;
    const xLabelsHeight = rotated ? Math.min(140, Math.max(40, longestX * 6.5 + 14)) : 28;
    const gap = 3;
    const byWidth = Math.floor((width - yLabelsWidth - (columns - 1) * gap) / columns);
    const byHeight = Math.floor((height - xLabelsHeight - (rows - 1) * gap) / rows);
    const cellSize = Math.max(12, Math.min(48, byWidth, byHeight));
    return (
        <div className="editor-chart-matrix-wrap">
            <MatrixChart
                className="editor-chart-mantine editor-chart-matrix"
                data={cells}
                xLabels={xNames}
                yLabels={yNames}
                withXLabels
                withYLabels
                cellSize={cellSize}
                gap={gap}
                cellRadius={4}
                xLabelsRotation={rotated ? -90 : 0}
                xLabelsHeight={xLabelsHeight}
                yLabelsWidth={yLabelsWidth}
                fontSize={11.5}
                colors={HEAT_COLORS}
                emptyColor="var(--app-surface-sunken)"
                withLegend={false}
                withTooltip
                getTooltipLabel={(cell) => `${cell.y} · ${cell.x}: ${formatValue(cell.value, spec.unit)}`}
            />
        </div>
    );
}

/** Mantine chart for one spec. The caller gives the width and the height; sparkline ignores the height. */
export default function ChartRenderer({ spec, width, height }: ChartRendererProps) {
    switch (spec.type) {
        case "bar":
            return <BarView spec={spec} height={height} />;
        case "line":
            return <LineView spec={spec} height={height} />;
        case "area":
            return <AreaView spec={spec} height={height} />;
        case "composite":
            return <CompositeView spec={spec} height={height} />;
        case "scatter":
            return <ScatterView spec={spec} height={height} />;
        case "bubble":
            return <BubbleView spec={spec} height={height} />;
        case "radar":
            return <RadarView spec={spec} height={height} />;
        case "pie":
        case "donut":
            return <RoundView spec={spec} width={width} height={height} />;
        case "funnel":
            return <FunnelView spec={spec} width={width} height={height} />;
        case "heatmap":
            return <HeatmapView spec={spec} width={width} height={height} />;
        case "sparkline":
            return (
                <Sparkline
                    className="editor-chart-mantine"
                    h={SPARKLINE_HEIGHT}
                    w="100%"
                    data={spec.series[0]?.values ?? []}
                    color={seriesColor(spec.series[0] ?? {}, 0)}
                    curveType={curveOf(spec)}
                    withGradient
                    fillOpacity={0.25}
                    strokeWidth={2}
                />
            );
        default:
            return null;
    }
}

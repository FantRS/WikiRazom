/*
 * The legend of every chart type: one component, one style. Bottom-left, 12.5px muted text, 8px dots, 16px between the
 * entries, wrapping on narrow screens. Heatmaps add their colour scale as the last entry. Not lazy: it is plain HTML.
 */
import type { LegendItem, LegendSpec } from "./chartModel";

export function ChartLegend({ items, scale }: LegendSpec) {
    return (
        <ul className="editor-chart-legend" aria-hidden="true">
            {items.map((item: LegendItem, index: number) => (
                <li key={`${item.label}-${index}`} className="editor-chart-legend-item">
                    <span className="editor-chart-dot" style={{ background: item.color }} />
                    <span className="editor-chart-legend-name">{item.label}</span>
                    {item.value && <span className="editor-chart-legend-value">{item.value}</span>}
                </li>
            ))}
            {scale && (
                <li className="editor-chart-legend-item editor-chart-legend-scale">
                    <span className="editor-chart-legend-name">{scale.from}</span>
                    <span className="editor-chart-scale">
                        {scale.colors.map((color, index) => (
                            <span key={index} className="editor-chart-scale-cell" style={{ background: color }} />
                        ))}
                    </span>
                    <span className="editor-chart-legend-name">{scale.to}</span>
                </li>
            )}
        </ul>
    );
}

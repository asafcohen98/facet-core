// Pure ECharts option builders. Colours come from the registered token theme, never from here.
// Every tooltip uses `renderMode: 'richText'`: ECharts' default HTML tooltip would put API text
// (host names, alert titles) into innerHTML. Rich text draws it on the chart surface instead.
import type { BarSeriesOption, GraphSeriesOption, HeatmapSeriesOption, LineSeriesOption } from 'echarts/charts';
import type {
  AriaComponentOption,
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption,
  VisualMapComponentOption,
} from 'echarts/components';
import type { ComposeOption } from 'echarts/core';

export type ChartOption = ComposeOption<
  | LineSeriesOption
  | BarSeriesOption
  | HeatmapSeriesOption
  | GraphSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | VisualMapComponentOption
  | AriaComponentOption
>;

const tooltip = (trigger: 'axis' | 'item'): TooltipComponentOption => ({ trigger, renderMode: 'richText', confine: true });
const aria = (description: string): AriaComponentOption => ({ enabled: true, label: { enabled: true, description } });

export interface TimeSeries {
  readonly name: string;
  /** [ISO time or epoch ms, value] */
  readonly points: readonly (readonly [string | number, number])[];
}

export function timelineOption(series: readonly TimeSeries[], opts: { kind?: 'line' | 'bar'; title?: string; stacked?: boolean } = {}): ChartOption {
  const kind = opts.kind ?? 'bar';
  return {
    aria: aria(opts.title ?? `Timeline of ${series.map((s) => s.name).join(', ')}`),
    tooltip: tooltip('axis'),
    legend: { show: series.length > 1, top: 0, type: 'scroll' },
    grid: { left: 8, right: 16, top: series.length > 1 ? 32 : 12, bottom: 8, containLabel: true },
    xAxis: { type: 'time' },
    yAxis: { type: 'value', minInterval: 1 },
    series: series.map((s) =>
      kind === 'bar'
        ? ({ type: 'bar', name: s.name, data: s.points.map((p) => [p[0], p[1]]), ...(opts.stacked === true ? { stack: 'total' } : {}), barMaxWidth: 18 } satisfies BarSeriesOption)
        : ({ type: 'line', name: s.name, data: s.points.map((p) => [p[0], p[1]]), showSymbol: false, ...(opts.stacked === true ? { stack: 'total', areaStyle: {} } : {}) } satisfies LineSeriesOption),
    ),
  };
}

export interface HeatmapData {
  readonly xLabels: readonly string[];
  readonly yLabels: readonly string[];
  /** [xIndex, yIndex, value] */
  readonly cells: readonly (readonly [number, number, number])[];
  readonly title?: string;
}

export function heatmapOption(d: HeatmapData): ChartOption {
  const max = d.cells.reduce((m, c) => Math.max(m, c[2]), 0);
  return {
    aria: aria(d.title ?? 'Heatmap'),
    tooltip: tooltip('item'),
    grid: { left: 8, right: 8, top: 8, bottom: 48, containLabel: true },
    xAxis: { type: 'category', data: [...d.xLabels], splitArea: { show: true }, axisLabel: { rotate: 30, interval: 0 } },
    yAxis: { type: 'category', data: [...d.yLabels], splitArea: { show: true } },
    visualMap: { min: 0, max: Math.max(1, max), calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, itemWidth: 10 },
    series: [
      {
        type: 'heatmap',
        name: d.title ?? 'Count',
        data: d.cells.map((c) => [c[0], c[1], c[2]]),
        label: { show: true, formatter: (p) => (Array.isArray(p.value) && p.value[2] !== 0 ? String(p.value[2]) : '') },
        emphasis: { itemStyle: { borderWidth: 1 } },
      },
    ],
  };
}

export interface GraphNode {
  readonly id: string;
  readonly label: string;
  readonly category: number;
  readonly value?: number;
}

export interface GraphData {
  readonly nodes: readonly GraphNode[];
  readonly links: readonly { readonly source: string; readonly target: string }[];
  readonly categories: readonly string[];
  readonly title?: string;
}

export function graphOption(d: GraphData): ChartOption {
  const maxValue = d.nodes.reduce((m, n) => Math.max(m, n.value ?? 1), 1);
  return {
    aria: aria(d.title ?? 'Graph'),
    tooltip: tooltip('item'),
    legend: { top: 0, data: [...d.categories] },
    series: [
      {
        type: 'graph',
        name: d.title ?? 'Graph',
        layout: 'force',
        roam: true,
        draggable: true,
        // Deterministic starting layout: same data, same picture (screenshots, demos).
        force: { initLayout: 'circular', repulsion: 140, edgeLength: [40, 90], gravity: 0.12, layoutAnimation: false },
        categories: d.categories.map((name) => ({ name })),
        label: { show: true, position: 'right', fontSize: 10 },
        labelLayout: { hideOverlap: true },
        data: d.nodes.map((n) => ({
          id: n.id,
          name: n.label,
          category: n.category,
          value: n.value ?? 1,
          symbolSize: 8 + 14 * Math.sqrt((n.value ?? 1) / maxValue),
        })),
        links: d.links.map((l) => ({ source: l.source, target: l.target })),
        lineStyle: { opacity: 0.6, curveness: 0.1 },
      },
    ],
  };
}

/** All tooltips in an option, for tests and audits. */
export function tooltipsOf(option: ChartOption): TooltipComponentOption[] {
  const t = option.tooltip;
  if (t === undefined) return [];
  return Array.isArray(t) ? t : [t];
}

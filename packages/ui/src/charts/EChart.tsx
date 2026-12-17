// Thin React wrapper around ECharts with the token theme registered once per token set.
import { BarChart, GraphChart, HeatmapChart, LineChart } from 'echarts/charts';
import { AriaComponent, GridComponent, LegendComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { init, registerTheme, use, type EChartsType } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { useEffect, useRef, type ReactNode } from 'react';
import { toEChartsTheme, type FacetTokens } from '@facet/tokens';
import { useFacetTokens } from '../theme';
import type { ChartOption } from './options';

use([LineChart, BarChart, HeatmapChart, GraphChart, GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, AriaComponent, SVGRenderer]);

const registered = new WeakMap<FacetTokens, string>();
let counter = 0;

/** Registers (once) and returns the ECharts theme name for a token set. */
export function echartsThemeFor(tokens: FacetTokens): string {
  const existing = registered.get(tokens);
  if (existing !== undefined) return existing;
  counter += 1;
  const name = `facet-${String(counter)}`;
  registerTheme(name, toEChartsTheme(tokens));
  registered.set(tokens, name);
  return name;
}

export interface EChartProps {
  readonly option: ChartOption;
  readonly height?: number;
  /** Accessible name for the chart region. */
  readonly label: string;
  readonly testId?: string;
}

export function EChart({ option, height = 260, label, testId }: EChartProps): ReactNode {
  const tokens = useFacetTokens();
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | undefined>(undefined);
  const theme = echartsThemeFor(tokens);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const instance = init(el, theme, { renderer: 'svg' });
    chart.current = instance;
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => instance.resize());
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      instance.dispose();
      chart.current = undefined;
    };
  }, [theme]);

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option, theme]);

  return <div ref={ref} role="img" aria-label={label} data-testid={testId} style={{ width: '100%', height }} />;
}

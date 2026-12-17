// FacetTokens → Mantine theme, ECharts theme, plain CSS variables. Pure functions.
import type { CSSVariablesResolver, MantineThemeOverride } from '@mantine/core';
import { mix, ramp } from './color';
import type { FacetTokens } from './tokens';

const px = (n: number): string => `${String(Math.round(n * 100) / 100)}px`;
const rem = (n: number): string => `${String(Math.round((n / 16) * 1000) / 1000)}rem`;

/** Mantine's own spacing scale (px), multiplied by density. */
const MANTINE_SPACING = { xs: 10, sm: 12, md: 16, lg: 20, xl: 32 } as const;

/**
 * Palette for Mantine's dark scheme, built from the tokens: dark[0] is text, dark[7] the body
 * background, dark[6] surfaces, dark[4] borders (the indices Mantine reads).
 */
function darkPalette(t: FacetTokens): [string, string, string, string, string, string, string, string, string, string] {
  const c = t.color;
  return [c.text, mix(c.text, c.textMuted, 0.5), c.textMuted, mix(c.textMuted, c.border, 0.5), c.border, mix(c.border, c.surface, 0.5), c.surface, c.background, mix(c.background, '#000000', 0.2), mix(c.background, '#000000', 0.4)];
}

export function toMantineTheme(t: FacetTokens): MantineThemeOverride {
  const r = t.radius;
  return {
    primaryColor: 'accent',
    primaryShade: { light: 6, dark: 6 },
    autoContrast: true,
    white: '#ffffff',
    black: t.colorScheme === 'dark' ? t.color.background : t.color.text,
    colors: {
      accent: ramp(t.color.accent),
      gray: ramp(t.color.neutral),
      danger: ramp(t.color.danger),
      warning: ramp(t.color.warning),
      success: ramp(t.color.success),
      info: ramp(t.color.info),
      dark: darkPalette(t),
    },
    fontFamily: t.font.body,
    fontFamilyMonospace: t.font.mono,
    headings: { fontFamily: t.font.heading, fontWeight: '600' },
    fontSizes: {
      xs: rem(t.font.size * 0.8),
      sm: rem(t.font.size * 0.9),
      md: rem(t.font.size),
      lg: rem(t.font.size * 1.15),
      xl: rem(t.font.size * 1.3),
    },
    defaultRadius: 'md',
    radius: { xs: px(r * 0.33), sm: px(r * 0.66), md: px(r), lg: px(r * 1.5), xl: px(r * 2) },
    spacing: Object.fromEntries(Object.entries(MANTINE_SPACING).map(([k, v]) => [k, rem(v * t.density)])),
    other: { facetTokens: t },
  };
}

/**
 * Surface colours Mantine takes from its own defaults (body, text, dimmed, borders), set from the
 * tokens for both colour schemes, so a token file fully decides how an element looks.
 */
export function toMantineCssVariablesResolver(t: FacetTokens): CSSVariablesResolver {
  const c = t.color;
  const scheme = {
    '--mantine-color-body': c.background,
    '--mantine-color-text': c.text,
    '--mantine-color-dimmed': c.textMuted,
    '--mantine-color-default': c.surface,
    '--mantine-color-default-hover': mix(c.surface, c.text, 0.06),
    '--mantine-color-default-color': c.text,
    '--mantine-color-default-border': c.border,
    '--mantine-color-placeholder': c.textMuted,
    '--mantine-color-anchor': c.accent,
  };
  return () => ({ variables: toCssVariables(t), light: scheme, dark: scheme });
}

/** `--facet-*` custom properties: for plain-HTML embeds, Carbon wrappers and anything not Mantine. */
export function toCssVariables(t: FacetTokens): Record<string, string> {
  const c = t.color;
  const vars: Record<string, string> = {
    '--facet-color-accent': c.accent,
    '--facet-color-on-accent': c.onAccent,
    '--facet-color-neutral': c.neutral,
    '--facet-color-background': c.background,
    '--facet-color-surface': c.surface,
    '--facet-color-text': c.text,
    '--facet-color-text-muted': c.textMuted,
    '--facet-color-border': c.border,
    '--facet-color-danger': c.danger,
    '--facet-color-warning': c.warning,
    '--facet-color-success': c.success,
    '--facet-color-info': c.info,
    '--facet-radius': px(t.radius),
    '--facet-font-body': t.font.body,
    '--facet-font-heading': t.font.heading,
    '--facet-font-mono': t.font.mono,
    '--facet-font-size': px(t.font.size),
    '--facet-density': String(t.density),
    '--facet-space': px(8 * t.density),
  };
  c.chart.forEach((v, i) => {
    vars[`--facet-chart-${String(i + 1)}`] = v;
  });
  return vars;
}

/** CSS text for `:root` and `:host` (works inside shadow roots too). */
export function toCssText(t: FacetTokens, selector = ':root, :host'): string {
  const body = Object.entries(toCssVariables(t))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  return `${selector} {\n  color-scheme: ${t.colorScheme};\n${body}\n}\n`;
}

/** An ECharts theme object (`echarts.registerTheme(name, theme)`) from the same tokens. */
export function toEChartsTheme(t: FacetTokens): Record<string, unknown> {
  const c = t.color;
  const axis = {
    axisLine: { show: true, lineStyle: { color: c.border } },
    axisTick: { show: false, lineStyle: { color: c.border } },
    axisLabel: { color: c.textMuted, fontFamily: t.font.body },
    splitLine: { show: true, lineStyle: { color: [mix(c.border, c.background, 0.4)] } },
    splitArea: { show: false },
    nameTextStyle: { color: c.textMuted },
  };
  return {
    color: [...c.chart],
    backgroundColor: 'transparent',
    textStyle: { fontFamily: t.font.body, color: c.text, fontSize: Math.round(t.font.size * 0.85) },
    title: { textStyle: { color: c.text, fontFamily: t.font.heading }, subtextStyle: { color: c.textMuted } },
    legend: { textStyle: { color: c.textMuted } },
    tooltip: {
      backgroundColor: c.surface,
      borderColor: c.border,
      borderRadius: t.radius,
      textStyle: { color: c.text, fontFamily: t.font.body },
    },
    categoryAxis: axis,
    valueAxis: axis,
    timeAxis: axis,
    logAxis: axis,
    visualMap: { inRange: { color: [mix(c.accent, c.background, 0.9), c.accent] }, textStyle: { color: c.textMuted } },
    graph: {
      itemStyle: { borderColor: c.background, borderWidth: 1 },
      lineStyle: { color: c.border, width: 1 },
      label: { color: c.text },
    },
    line: { symbol: 'circle', symbolSize: 4, smooth: false, lineStyle: { width: 2 } },
    bar: { itemStyle: { borderRadius: Math.min(t.radius, 4) } },
  };
}

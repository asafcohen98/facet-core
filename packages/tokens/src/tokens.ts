// The token contract: the only customisation surface (CLAUDE.md, Stack). A vendor changes these
// and every element restyles; nobody forks components.
import { colorValue, dimensionPx, flatten, fontFamilyValue, numberValue, TokenError, type FlatToken } from './dtcg';

export interface FacetTokens {
  readonly name: string;
  readonly colorScheme: 'light' | 'dark';
  readonly color: {
    readonly accent: string;
    readonly onAccent: string;
    readonly neutral: string;
    readonly background: string;
    readonly surface: string;
    readonly text: string;
    readonly textMuted: string;
    readonly border: string;
    readonly danger: string;
    readonly warning: string;
    readonly success: string;
    readonly info: string;
    readonly chart: readonly string[];
  };
  /** Base corner radius in px. */
  readonly radius: number;
  readonly font: { readonly body: string; readonly mono: string; readonly heading: string; readonly size: number };
  /** Spacing multiplier: 1 is comfortable, 0.75 compact, 1.25 roomy. */
  readonly density: number;
}

/** Token paths, for documentation and error messages. */
export const TOKEN_PATHS = {
  'color.accent': 'Brand accent: buttons, links, focus, first chart series.',
  'color.on-accent': 'Text on the accent colour.',
  'color.neutral': 'Base grey for borders, fills and the grey palette.',
  'color.background': 'Page / element background.',
  'color.surface': 'Cards, table headers, inputs.',
  'color.text': 'Body text.',
  'color.text-muted': 'Secondary text.',
  'color.border': 'Dividers and outlines.',
  'color.status.danger': 'Critical, destructive, blocked.',
  'color.status.warning': 'High, needs approval.',
  'color.status.success': 'Healthy, allowed, resolved.',
  'color.status.info': 'Informational.',
  'color.chart.1 … color.chart.6': 'Chart series, in order.',
  'radius.base': 'Corner radius.',
  'font.family.body': 'Body font stack.',
  'font.family.heading': 'Heading font stack (defaults to body).',
  'font.family.mono': 'Monospace font stack (ids, IPs, code).',
  'font.size.base': 'Base text size.',
  'density.scale': 'Spacing multiplier (0.6 to 1.6).',
  'mode.color-scheme': '"light" or "dark".',
} as const;

export function resolveTokens(doc: unknown): FacetTokens {
  const flat = flatten(doc);
  const get = (path: string): FlatToken => {
    const t = flat.get(path);
    if (t === undefined) throw new TokenError(`Missing token "${path}".`);
    return t;
  };
  const opt = (path: string): FlatToken | undefined => flat.get(path);
  const color = (path: string): string => colorValue(get(path));

  const chart: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const t = opt(`color.chart.${String(i)}`);
    if (t === undefined) break;
    chart.push(colorValue(t));
  }
  if (chart.length < 3) throw new TokenError('At least three chart colours are needed (color.chart.1 … color.chart.3).');

  const schemeToken = opt('mode.color-scheme');
  const scheme = schemeToken?.value ?? 'light';
  if (scheme !== 'light' && scheme !== 'dark') throw new TokenError('"mode.color-scheme" must be "light" or "dark".');

  const density = opt('density.scale');
  const densityValue = density === undefined ? 1 : numberValue(density);
  if (densityValue < 0.6 || densityValue > 1.6) throw new TokenError('"density.scale" must be between 0.6 and 1.6.');
  const radius = dimensionPx(get('radius.base'));
  if (radius < 0 || radius > 32) throw new TokenError('"radius.base" must be between 0 and 32 px.');
  const size = dimensionPx(get('font.size.base'));
  if (size < 11 || size > 20) throw new TokenError('"font.size.base" must be between 11 and 20 px.');

  const body = fontFamilyValue(get('font.family.body'));
  const heading = opt('font.family.heading');
  const meta = (doc as Record<string, unknown>)['$description'];
  return {
    name: typeof meta === 'string' ? meta : 'tokens',
    colorScheme: scheme,
    color: {
      accent: color('color.accent'),
      onAccent: color('color.on-accent'),
      neutral: color('color.neutral'),
      background: color('color.background'),
      surface: color('color.surface'),
      text: color('color.text'),
      textMuted: color('color.text-muted'),
      border: color('color.border'),
      danger: color('color.status.danger'),
      warning: color('color.status.warning'),
      success: color('color.status.success'),
      info: color('color.status.info'),
      chart,
    },
    radius,
    font: {
      body,
      heading: heading === undefined ? body : fontFamilyValue(heading),
      mono: fontFamilyValue(get('font.family.mono')),
      size,
    },
    density: densityValue,
  };
}

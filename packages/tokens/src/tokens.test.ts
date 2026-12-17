import { describe, expect, it } from 'vitest';
import {
  contrast,
  flatten,
  ramp,
  resolveTokens,
  tokenDocuments,
  tokenSets,
  toCssText,
  toCssVariables,
  toEChartsTheme,
  toMantineCssVariablesResolver,
  toMantineTheme,
  TokenError,
  type FacetTokens,
} from './index';

const clone = <T>(v: T): T => structuredClone(v);
type Doc = Record<string, Record<string, unknown>>;

describe('DTCG parsing', () => {
  it('inherits $type from groups and resolves aliases', () => {
    const flat = flatten({ color: { $type: 'color', a: { $value: '#112233' }, b: { $value: '{color.a}' } } });
    expect(flat.get('color.b')).toEqual({ path: 'color.b', type: 'color', value: '#112233' });
  });

  it('reports unknown and circular aliases by path', () => {
    expect(() => flatten({ c: { $type: 'color', a: { $value: '{c.zz}' } } })).toThrow(/Unknown token "\{c\.zz\}" \(referenced by c\.a\)/);
    expect(() => flatten({ c: { $type: 'color', a: { $value: '{c.b}' }, b: { $value: '{c.a}' } } })).toThrow(/Circular token reference: c\.a → c\.b → c\.a/);
  });

  it('requires a $type', () => {
    expect(() => flatten({ a: { $value: 1 } })).toThrow(/has no \$type/);
  });

  it('accepts both string and 2025.10 object values', () => {
    const doc = clone(tokenDocuments.facet) as unknown as Doc;
    (doc['color'] as Record<string, unknown>)['accent'] = { $value: { colorSpace: 'srgb', components: [0, 0.5, 1], hex: '#0080FF' } };
    (doc['radius'] as Record<string, unknown>)['base'] = { $type: 'dimension', $value: { value: 0.5, unit: 'rem' } };
    const t = resolveTokens(doc);
    expect(t.color.accent).toBe('#0080ff');
    expect(t.radius).toBe(8);
  });
});

describe('token validation', () => {
  const broken = (mutate: (d: Doc) => void): (() => FacetTokens) => {
    const doc = clone(tokenDocuments.facet) as unknown as Doc;
    mutate(doc);
    return () => resolveTokens(doc);
  };

  it.each<[string, (d: Doc) => void, RegExp]>([
    ['missing accent', (d) => delete (d['color'] as Record<string, unknown>)['accent'], /Missing token "color\.accent"|Unknown token "\{color\.accent\}"/],
    ['non-hex colour', (d) => ((d['color'] as Record<string, unknown>)['text'] = { $value: 'red' }), /must be a hex colour/],
    ['radius in %', (d) => ((d['radius'] as Record<string, unknown>)['base'] = { $type: 'dimension', $value: '50%' }), /px or rem/],
    ['radius too large', (d) => ((d['radius'] as Record<string, unknown>)['base'] = { $type: 'dimension', $value: '80px' }), /between 0 and 32/],
    ['font size too small', (d) => (((d['font'] as Doc)['size'] as Record<string, unknown>)['base'] = { $type: 'dimension', $value: '8px' }), /between 11 and 20/],
    ['density out of range', (d) => ((d['density'] as Record<string, unknown>)['scale'] = { $type: 'number', $value: 3 }), /between 0\.6 and 1\.6/],
    ['bad scheme', (d) => ((d['mode'] as Record<string, unknown>)['color-scheme'] = { $type: 'string', $value: 'sepia' }), /"light" or "dark"/],
    ['CSS injection in a font', (d) => (((d['font'] as Doc)['family'] as Record<string, unknown>)['body'] = { $value: ['x; } body { display:none'] }), /unsafe font name/],
    ['too few chart colours', (d) => {
      const color = d['color'] as Doc;
      const chart = color['chart'] as Record<string, unknown>;
      color['chart'] = Object.fromEntries(Object.entries(chart).filter(([k]) => !['3', '4', '5', '6'].includes(k)));
    }, /three chart colours/],
  ])('rejects %s', (_name, mutate, message) => {
    expect(broken(mutate)).toThrow(TokenError);
    expect(broken(mutate)).toThrow(message);
  });
});

describe.each(Object.entries(tokenSets))('token set "%s"', (_name, t) => {
  it('meets WCAG contrast: text 4.5:1, muted text 4.5:1, text on accent 4.5:1, status colours 3:1', () => {
    expect(contrast(t.color.text, t.color.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.color.text, t.color.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.color.textMuted, t.color.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.color.onAccent, t.color.accent)).toBeGreaterThanOrEqual(4.5);
    for (const c of [t.color.danger, t.color.warning, t.color.success, t.color.info, t.color.accent]) {
      expect(contrast(c, t.color.background)).toBeGreaterThanOrEqual(3);
    }
  });

  it('generates a Mantine theme whose primary shade is exactly the accent token', () => {
    const theme = toMantineTheme(t);
    expect(theme.primaryColor).toBe('accent');
    expect(theme.colors?.['accent']?.[6]).toBe(t.color.accent);
    expect(theme.fontFamily).toBe(t.font.body);
    expect(theme.radius?.['md']).toBe(`${String(t.radius)}px`);
    expect(theme.colors?.['dark']?.[7]).toBe(t.color.background);
  });

  it('sets Mantine surface variables for both colour schemes', () => {
    const vars = toMantineCssVariablesResolver(t)(toMantineTheme(t) as never);
    for (const scheme of [vars.light, vars.dark]) {
      expect(scheme['--mantine-color-body']).toBe(t.color.background);
      expect(scheme['--mantine-color-text']).toBe(t.color.text);
    }
    expect(vars.variables['--facet-color-accent']).toBe(t.color.accent);
  });

  it('generates an ECharts theme from the same tokens', () => {
    const e = toEChartsTheme(t);
    expect(e['color']).toEqual(t.color.chart);
    expect((e['textStyle'] as { fontFamily: string }).fontFamily).toBe(t.font.body);
  });

  it('generates CSS variables for :root and :host', () => {
    const css = toCssText(t);
    expect(css.startsWith(':root, :host {')).toBe(true);
    expect(css).toContain(`--facet-color-accent: ${t.color.accent};`);
    expect(css).toContain(`color-scheme: ${t.colorScheme};`);
    expect(Object.keys(toCssVariables(t))).toHaveLength(19 + t.color.chart.length);
  });
});

describe('the two shipped sets', () => {
  it('differ in every dimension a vendor would change', () => {
    const { facet, halvard } = tokenSets;
    expect(facet.colorScheme).not.toBe(halvard.colorScheme);
    expect(facet.color.accent).not.toBe(halvard.color.accent);
    expect(facet.radius).not.toBe(halvard.radius);
    expect(facet.font.body).not.toBe(halvard.font.body);
    expect(facet.density).not.toBe(halvard.density);
    expect(toMantineTheme(facet)).not.toEqual(toMantineTheme(halvard));
  });

  it('scales Mantine spacing with density', () => {
    expect(toMantineTheme(tokenSets.facet).spacing?.['md']).toBe('1rem');
    expect(toMantineTheme(tokenSets.halvard).spacing?.['md']).toBe('0.7rem');
  });
});

describe('ramp', () => {
  it('keeps the base at index 6 and goes light to dark', () => {
    const r = ramp('#3b5bdb');
    expect(r).toHaveLength(10);
    expect(r[6]).toBe('#3b5bdb');
    expect(contrast(r[0], '#ffffff')).toBeLessThan(contrast(r[9], '#ffffff'));
  });
});

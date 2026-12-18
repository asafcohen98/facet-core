import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractContracts, mergeArgTypes, type ComponentContract } from './index';

const entry = fileURLToPath(new URL('./__fixtures__/lib.ts', import.meta.url));
const halvard = fileURLToPath(new URL('../../../apps/demo-vendor-ui/src/index.ts', import.meta.url));

function one(): ComponentContract {
  const file = extractContracts({ entry, library: 'fixture', libraryVersion: '1.0.0' });
  expect(file.components.map((c) => c.name)).toEqual(['Chart']); // helpers and type exports are skipped
  return file.components[0] as ComponentContract;
}

describe('extractContracts', () => {
  it('reads props with types, required flags, descriptions and defaults', () => {
    const c = one();
    expect(c.description).toBe('Plots points.');
    const tone = c.props.find((p) => p.name === 'tone');
    expect(tone).toEqual({ name: 'tone', type: { kind: 'string', enum: ['calm', 'loud'] }, required: false, description: 'Colour mood.', default: 'calm' });
    expect(c.props.find((p) => p.name === 'size')?.type).toEqual({ kind: 'number', enum: [1, 2, 3] });
    expect(c.props.find((p) => p.name === 'visible')?.type).toEqual({ kind: 'boolean' });
    expect(c.props.find((p) => p.name === 'footer')?.type.kind).toBe('unknown');
  });

  it('resolves array item shapes, nested objects included', () => {
    const points = one().props.find((p) => p.name === 'points');
    expect(points?.required).toBe(true);
    expect(points?.type).toEqual({
      kind: 'array',
      items: {
        kind: 'object',
        name: 'Point',
        props: [
          { name: 'x', type: { kind: 'number' }, required: true, description: 'Horizontal position.' },
          { name: 'y', type: { kind: 'number' }, required: false },
          {
            name: 'meta',
            type: { kind: 'object', props: [
              { name: 'label', type: { kind: 'string' }, required: true },
              { name: 'tags', type: { kind: 'array', items: { kind: 'string' } }, required: true },
            ] },
            required: true,
          },
        ],
      },
    });
  });

  it('turns callback props into events with typed params', () => {
    const c = one();
    expect(c.props.some((p) => p.name.startsWith('on'))).toBe(false);
    expect(c.events.map((e) => e.name)).toEqual(['onPick', 'onClear']);
    const pick = c.events[0];
    expect(pick?.params.map((p) => [p.name, p.type.kind])).toEqual([['index', 'number'], ['point', 'object']]);
    expect(pick?.description).toBe('Fired when a point is picked.');
    expect(c.events[1]?.required).toBe(true);
  });

  it('extracts the Halvard UI library', () => {
    const file = extractContracts({ entry: halvard, library: '@facet-app/demo-vendor-ui', libraryVersion: '0.0.0' });
    expect(file.components.map((c) => c.name)).toEqual(['ActionButton', 'AlertFeed', 'HostsTable', 'RiskCard']);
    const table = file.components.find((c) => c.name === 'HostsTable');
    const rows = table?.props.find((p) => p.name === 'rows')?.type;
    expect(rows?.kind === 'array' && rows.items.kind === 'object' && rows.items.props.find((p) => p.name === 'state')?.type)
      .toEqual({ kind: 'string', enum: ['active', 'contained'] });
    expect(table?.events.map((e) => `${e.name}(${e.params.map((p) => p.name).join()})`)).toEqual(['onContain(id)', 'onRelease(id)']);
  });
});

describe('mergeArgTypes (Storybook as an optional source)', () => {
  it('narrows free strings to Storybook options and fills missing descriptions', () => {
    const merged = mergeArgTypes(one(), {
      variant: { options: ['a', 'b'] },
      visible: { description: 'Whether the chart shows.' },
      onClear: { description: 'Fired when cleared.' },
    });
    expect(merged.sources).toEqual(['typescript', 'storybook']);
    expect(merged.props.find((p) => p.name === 'variant')?.type).toEqual({ kind: 'string', enum: ['a', 'b'] });
    expect(merged.props.find((p) => p.name === 'visible')?.description).toBe('Whether the chart shows.');
    expect(merged.events.find((e) => e.name === 'onClear')?.description).toBe('Fired when cleared.');
  });

  it('never overrides TypeScript or invents props', () => {
    const base = one();
    const merged = mergeArgTypes(base, {
      tone: { options: ['other'], description: 'ignored: TypeScript already documents it' },
      ghost: { description: 'not a prop' },
    });
    expect(merged).toBe(base);
  });
});

import { describe, expect, it } from 'vitest';
import { matchBoolean, matchEnums, stem, tokens, valueNote } from './index';

describe('tokens', () => {
  it('splits camelCase, snake_case and dotted paths, stems and folds synonyms', () => {
    expect(tokens('lastCheckIn')).toEqual(['last', 'seen']);
    expect(tokens('last_seen')).toEqual(['last', 'seen']);
    expect(tokens('hostname')).toEqual(['host', 'name']);
    expect(tokens('mitreId')).toEqual(['technique', 'id']);
    expect(tokens('os.name')).toEqual(['os', 'name']);
    expect(tokens('Operating system name and version.', { prose: true })).toEqual(['os', 'name', 'version']);
    expect(tokens('device', { synonyms: false })).toEqual(['device']);
    expect(stem('contains')).toBe('contain');
    expect(stem('contained')).toBe('contain');
  });
});

describe('enum value maps', () => {
  it('reads value notes from "value: text" and inline mentions', () => {
    const d = 'Network state. online: normal network access. isolated: network-contained by Halvard.';
    expect(valueNote(d, 'isolated', ['online', 'isolated']).trim()).toBe('network-contained by Halvard.');
    expect(valueNote('Urgency, sev1 (most urgent) to sev5 (informational).', 'sev5', ['sev1', 'sev5']).trim()).toBe('(informational)');
  });

  it('maps documented values, then the only value left', () => {
    const m = matchEnums(
      { values: ['online', 'isolated'], description: 'online: normal network access. isolated: network-contained by Halvard.' },
      { values: ['active', 'contained'], description: '"contained" when the device is cut off from the network.' },
    );
    expect(m?.map).toEqual({ isolated: 'contained', online: 'active' });
    expect(m?.complete).toBe(true);
  });

  it('falls back to declared order only when value counts match', () => {
    const m = matchEnums({ values: ['critical', 'high', 'low'] }, { values: ['p1', 'p2', 'p3'] });
    expect(m?.map).toEqual({ critical: 'p1', high: 'p2', low: 'p3' });
    expect(m?.quality).toBeCloseTo(0.6);
    expect(matchEnums({ values: ['a', 'b', 'c'] }, { values: ['x', 'y'] })).toBeUndefined();
  });

  it('rejects maps that leave most source values without a target', () => {
    expect(matchEnums({ values: ['active', 'pending', 'never_connected', 'disconnected'] }, { values: ['active', 'contained'] })).toBeUndefined();
  });

  it('maps an enum to a boolean only when one value is named like the prop', () => {
    expect(matchBoolean({ values: ['open', 'resolved'] }, { name: 'open' })?.map).toEqual({ open: true, resolved: false });
    expect(matchBoolean({ values: ['open', 'resolved'] }, { name: 'isOpen' })?.map).toEqual({ open: true, resolved: false });
    expect(matchBoolean({ values: ['new', 'closed'] }, { name: 'open' })).toBeUndefined();
  });
});

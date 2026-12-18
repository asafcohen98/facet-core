import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { seedAll } from '../../../apps/demo-vendor-api/src/seed';
import { applyTransform, bindList, bindRecord, parseMapping, readPath, type ComponentMapping, type Transform } from './index';

const file = parseMapping(JSON.parse(readFileSync(fileURLToPath(new URL('../../../config/mappings/halvard/mapping.json', import.meta.url)), 'utf8')));
const get = (resource: string, component: string): ComponentMapping => {
  const m = file.mappings.find((x) => x.resource === resource && x.component === component);
  if (!m) throw new Error('missing mapping');
  return m;
};

describe('applyTransform', () => {
  it('maps known enum values and renders unknown ones as empty, never guessed', () => {
    const t = { kind: 'enum', map: { online: 'active', isolated: 'contained' } } as const;
    expect(applyTransform('isolated', t)).toBe('contained');
    expect(applyTransform('quarantined', t)).toBeUndefined();
    expect(applyTransform('constructor', t)).toBeUndefined();
  });
  it('normalises dates and buckets numbers', () => {
    expect(applyTransform('2026-12-17T10:00:00+01:00', { kind: 'date', to: 'iso8601' })).toBe('2026-12-17T09:00:00.000Z');
    expect(applyTransform('not a date', { kind: 'date', to: 'epoch-ms' })).toBeUndefined();
    const bands: Transform = { kind: 'number-to-label', bands: [{ min: 0, label: 'low' }, { min: 50, label: 'high' }] };
    expect([applyTransform(10, bands), applyTransform(50, bands), applyTransform(-5, bands)]).toEqual(['low', 'high', 'low']);
  });
  it('passes scalars only: objects in API data never reach a prop', () => {
    expect(applyTransform({ toString: 'x' }, undefined)).toBeUndefined();
    expect(applyTransform('<b>text</b>', undefined)).toBe('<b>text</b>'); // stays text; components render text
  });
  it('reads own properties only', () => {
    expect(readPath({ os: { name: 'Linux' } }, 'os.name')).toBe('Linux');
    expect(readPath({}, 'constructor')).toBeUndefined();
    expect(readPath({ a: [1] }, 'a.0')).toBeUndefined();
  });
});

describe('binding seeded Halvard records with the generated mapping.json', () => {
  const [acme] = seedAll(Date.UTC(2026, 11, 17, 12));
  if (!acme) throw new Error('no seed');

  it('fills every HostsTable row prop with the right type', () => {
    const { rows } = bindList(acme.hosts, get('hosts', 'HostsTable')) as { rows: Record<string, unknown>[] };
    expect(rows).toHaveLength(acme.hosts.length);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['address', 'assignee', 'id', 'lastCheckIn', 'name', 'platform', 'risk', 'state']);
      expect(['active', 'contained']).toContain(row.state);
      expect(typeof row.risk).toBe('number');
    }
  });

  it('maps alert severity and status into Halvard UI levels and booleans', () => {
    const { items } = bindList(acme.alerts, get('alerts', 'AlertFeed')) as { items: Record<string, unknown>[] };
    for (const [i, a] of acme.alerts.entries()) {
      expect(items[i]?.level).toBe({ critical: 'sev1', high: 'sev2', medium: 'sev3', low: 'sev4', informational: 'sev5' }[a.severity]);
      expect(items[i]?.open).toBe(a.status === 'open');
    }
  });

  it('binds one record for RiskCard', () => {
    const host = acme.hosts[0];
    expect(bindRecord(host, get('hosts', 'RiskCard'))).toEqual({ name: host?.hostname, score: host?.risk_score, caption: host?.os });
  });

  it('rejects mapping files with unexpected shapes', () => {
    expect(() => parseMapping({ ...file, version: 2 })).toThrow();
    const bad = structuredClone(file) as { mappings: { bindings: { source: string }[] }[] };
    const first = bad.mappings[0]?.bindings[0];
    if (first) first.source = 'a..b';
    expect(() => parseMapping(bad)).toThrow();
  });
});

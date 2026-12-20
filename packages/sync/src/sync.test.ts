import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ContractsFile } from '@facet/contracts';
import { parseMapping, parseManifest, type ManifestInput } from '@facet/runtime';
import type { MappingFile } from '@facet/mapper';
import { parseSpec } from '@facet/spec-parser';
import { diffContracts, diffSpecs, syncUpstream, type SyncInput } from './index';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const json = (p: string): unknown => JSON.parse(readFileSync(ROOT + p, 'utf8')) as unknown;
type RawSpec = { components: { schemas: Record<string, { properties: Record<string, Record<string, unknown>>; required?: string[] }> }; paths: Record<string, Record<string, unknown>> };

const specNow = json('specs/halvard.json') as RawSpec;
const specNext = json('specs/releases/halvard-next.json') as RawSpec;
const uiNow = json('config/components/halvard/contracts.json') as ContractsFile;
const uiNext = json('specs/releases/halvard-ui-next.contracts.json') as ContractsFile;
const mapping = parseMapping(json('config/mappings/halvard/mapping.json')) as MappingFile;
const manifests = readdirSync(ROOT + 'config/manifests/halvard').filter((f) => f.endsWith('.json')).map((f) => json(`config/manifests/halvard/${f}`) as ManifestInput);

const input = (over: Partial<SyncInput> = {}): SyncInput => ({
  specBefore: parseSpec(specNow), specAfter: parseSpec(specNow), contractsBefore: uiNow, contractsAfter: uiNow, mapping, manifests, date: '2026-12-20', ...over,
});
/** A copy of the current spec with an edit to one schema. */
function edit(fn: (s: RawSpec) => void): ReturnType<typeof parseSpec> {
  const s = structuredClone(specNow);
  fn(s);
  return parseSpec(s);
}
const pair = (r: ReturnType<typeof syncUpstream>, key: string) => r.pairs.find((p) => p.pair === key);

describe('diff', () => {
  it('finds nothing between identical contracts', () => {
    expect(diffSpecs(parseSpec(specNow), parseSpec(specNow))).toEqual([]);
    expect(diffContracts(uiNow, uiNow)).toEqual([]);
  });

  it('classifies the scripted API release: a rename, an added field and a removed enum value', () => {
    const changes = diffSpecs(parseSpec(specNow), parseSpec(specNext));
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'field-renamed', resource: 'hosts', from: 'hostname', to: 'host_name' }));
    expect(changes).toContainEqual({ kind: 'field-added', resource: 'hosts', field: 'site' });
    expect(changes).toContainEqual({ kind: 'enum-value-removed', resource: 'alerts', field: 'severity', value: 'informational' });
    expect(changes).toHaveLength(3);
  });

  it('classifies the component release: a renamed prop', () => {
    expect(diffContracts(uiNow, uiNext)).toEqual([expect.objectContaining({ kind: 'prop-renamed', component: 'HostsTable', from: 'rows[].name', to: 'rows[].label' })]);
  });

  it('treats an unrelated replacement as a removal plus an addition, not a rename', () => {
    const after = edit((s) => {
      const host = s.components.schemas.Host;
      if (!host) throw new Error('no Host');
      delete host.properties.os;
      host.properties.cost_centre = { type: 'string', description: 'Finance code the device is billed to.' };
    });
    const kinds = diffSpecs(parseSpec(specNow), after).filter((c) => c.resource === 'hosts').map((c) => c.kind);
    expect(kinds).toEqual(['field-removed', 'field-added']);
  });

  it('reports type changes, added and removed enum values and removed actions', () => {
    const after = edit((s) => {
      const host = s.components.schemas.Host;
      if (!host) throw new Error('no Host');
      host.properties.risk_score = { type: 'string', description: 'Risk band.' };
      (host.properties.status as { enum: string[] }).enum.push('quarantined');
      s.paths = Object.fromEntries(Object.entries(s.paths).filter(([p]) => !p.endsWith('/isolate')));
    });
    const changes = diffSpecs(parseSpec(specNow), after);
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'type-changed', field: 'risk_score' }));
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'enum-value-added', field: 'status', value: 'quarantined' }));
    expect(changes).toContainEqual({ kind: 'action-removed', resource: 'hosts', action: 'isolateHost' });
  });
});

describe('syncUpstream: the four scripted changes', () => {
  const r = syncUpstream(input({ specAfter: parseSpec(specNext), contractsAfter: uiNext }));

  it('carries renames over and publishes the hosts mapping with no review', () => {
    const hosts = pair(r, 'hosts:HostsTable');
    expect(hosts?.status).toBe('publish');
    const label = hosts?.mapping.bindings.find((b) => b.target === 'rows[].label');
    expect(label?.source).toBe('host_name');
    expect(label?.confidence).toBeGreaterThanOrEqual(0.6);
    expect(hosts?.mapping.bindings.some((b) => b.target === 'rows[].name' || b.source === 'hostname')).toBe(false);
    expect(hosts?.renames).toEqual({ host_name: 'hostname' });
    expect(pair(r, 'hosts:RiskCard')?.status).toBe('publish');
    // Bindings no change touched are left exactly as they were.
    const before = mapping.mappings.find((m) => m.component === 'HostsTable');
    for (const b of before?.bindings ?? []) {
      if (b.source !== 'hostname') expect(hosts?.mapping.bindings).toContainEqual(b);
    }
  });

  it('never binds the new field: it waits for classification without blocking', () => {
    expect(r.pairs.flatMap((p) => p.mapping.bindings).some((b) => b.source === 'site')).toBe(false);
    expect(r.reviews).toContainEqual(expect.objectContaining({ kind: 'classify', pair: 'hosts', target: 'site' }));
  });

  it('turns the removed enum value into a review item and keeps serving the previous alerts mapping', () => {
    const alerts = pair(r, 'alerts:AlertFeed');
    expect(alerts?.status).toBe('review');
    expect(alerts?.reviews).toEqual([expect.objectContaining({ kind: 'mapping', target: 'items[].level' })]);
    expect(alerts?.kept).toEqual(mapping.mappings.find((m) => m.component === 'AlertFeed'));
    expect(r.mapping.mappings.find((m) => m.component === 'AlertFeed')).toEqual(alerts?.kept);
    expect(r.status).toBe('review');
  });

  it('versions the hosts element with a changelog and its renames; the alerts element keeps its version', () => {
    const hosts = r.elements.find((e) => e.element === 'halvard.hosts');
    expect(hosts?.from).toBe('1.0.0');
    expect(hosts?.to).toBe('1.1.0');
    const m = parseManifest(hosts?.manifest);
    expect(m.fields.map((f) => f.path)).toContain('host_name');
    expect(m.fields.map((f) => f.path)).not.toContain('hostname');
    const entry = m.lifecycle.changelog.at(-1);
    expect(entry).toMatchObject({ version: '1.1.0', date: '2026-12-20', renames: [{ from: 'hostname', to: 'host_name' }] });
    expect(entry?.note).toContain('renamed to `host_name`');
    expect(hosts?.previous.map((x) => x.component).sort()).toEqual(['HostsTable', 'RiskCard']);
    const alerts = r.elements.find((e) => e.element === 'halvard.alerts');
    expect(alerts?.to).toBe('1.0.0');
    for (const e of r.elements) expect(() => parseManifest(e.manifest)).not.toThrow();
    expect(r.mapping.library.version).toBe('1.1.0');
    expect(() => parseMapping(r.mapping)).not.toThrow();
  });
});

describe('syncUpstream: other changes', () => {
  it('is a no-op when nothing changed', () => {
    const r = syncUpstream(input());
    expect(r.status).toBe('unchanged');
    expect(r.mapping.mappings).toEqual(mapping.mappings);
    expect(r.elements.every((e) => e.to === e.from)).toBe(true);
  });

  it('a removed bound field opens a review and keeps the old mapping serving', () => {
    const after = edit((s) => {
      const host = s.components.schemas.Host;
      if (!host) throw new Error('no Host');
      delete host.properties.os;
      host.required = (host.required ?? []).filter((x) => x !== 'os');
    });
    const r = syncUpstream(input({ specAfter: after }));
    const hosts = pair(r, 'hosts:HostsTable');
    expect(hosts?.status).toBe('review');
    expect(hosts?.reviews[0]?.target).toBe('rows[].platform');
    expect(r.mapping.mappings.find((m) => m.component === 'HostsTable')).toEqual(mapping.mappings.find((m) => m.component === 'HostsTable'));
    expect(r.elements.find((e) => e.element === 'halvard.hosts')?.to).toBe('1.0.0');
  });

  it('a type change on a bound field opens a review', () => {
    const after = edit((s) => {
      const host = s.components.schemas.Host;
      if (host) host.properties.risk_score = { type: 'string', description: 'Risk band.' };
    });
    expect(pair(syncUpstream(input({ specAfter: after })), 'hosts:HostsTable')?.status).toBe('review');
  });

  it('a removed action behind a bound event opens a review', () => {
    const after = edit((s) => {
      s.paths = Object.fromEntries(Object.entries(s.paths).filter(([p]) => !p.endsWith('/isolate')));
    });
    const hosts = pair(syncUpstream(input({ specAfter: after })), 'hosts:HostsTable');
    expect(hosts?.status).toBe('review');
    expect(hosts?.reviews).toContainEqual(expect.objectContaining({ target: 'onContain' }));
  });

  it('a removed component prop with data opens a review', () => {
    const after: ContractsFile = structuredClone(uiNow);
    const card = after.components.find((c) => c.name === 'RiskCard');
    if (card) (card as { props: unknown[] }).props = card.props.filter((p) => p.name !== 'score');
    const r = syncUpstream(input({ contractsAfter: after }));
    expect(pair(r, 'hosts:RiskCard')?.status).toBe('review');
    expect(pair(r, 'hosts:HostsTable')?.status).toBe('unchanged');
  });

  it('a new optional enum value on an unbound field is published with a changelog only', () => {
    const after = edit((s) => {
      const v = s.components.schemas.Vulnerability?.properties.severity as { enum?: string[] } | undefined;
      v?.enum?.push('none');
    });
    const r = syncUpstream(input({ specAfter: after }));
    expect(r.status).toBe('published');
    expect(r.reviews).toEqual([]);
  });
});

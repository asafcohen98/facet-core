import { describe, expect, it } from 'vitest';
import type { ComponentContract } from '@facet/contracts';
import type { Resource } from '@facet/spec-parser';
import { mapHeuristic, score, shapeOf, type LabelledCase } from './index';
import { component, halvardSpec, labels, resource, wazuhSpec } from './test-helpers';

const specs = { 'specs/halvard.json': halvardSpec(), 'specs/wazuh-5.0.0.json': wazuhSpec() } as const;

describe('stage 1 heuristics on the labelled cases', () => {
  for (const c of labels().cases as LabelledCase[]) {
    it(`${c.id} matches the hand labels with no edits`, () => {
      const m = mapHeuristic(resource(specs[c.spec as keyof typeof specs], c.resource), component(c.component));
      const s = score(m, c);
      expect(s.errors).toEqual([]);
      for (const u of c.unbound) {
        expect(m.bindings.some((b) => b.target === u)).toBe(false);
        expect(m.events.some((e) => e.event === u)).toBe(false);
      }
    });
  }

  it('flags uncertain bindings for review instead of hiding them', () => {
    const m = mapHeuristic(resource(halvardSpec(), 'alerts'), component('AlertFeed'));
    expect(m.review).toEqual(['onAcknowledge']); // "acknowledge" vs "resolve": the only item action, but not the same verb
    const ack = m.events[0];
    expect(ack?.args).toEqual([{ param: 'key', source: 'id' }]);
  });

  it('records transforms: enum maps and date normalisation', () => {
    const m = mapHeuristic(resource(halvardSpec(), 'hosts'), component('HostsTable'));
    expect(m.bindings.find((b) => b.target === 'rows[].lastCheckIn')?.transform).toEqual({ kind: 'date', to: 'iso8601' });
    expect(m.bindings.find((b) => b.target === 'rows[].state')?.transform).toEqual({ kind: 'enum', map: { online: 'active', isolated: 'contained' } });
  });

  it('flattens nested paths (Wazuh os.platform)', () => {
    const m = mapHeuristic(resource(wazuhSpec(), 'agents'), component('HostsTable'));
    expect(['os.name', 'os.platform']).toContain(m.bindings.find((b) => b.target === 'rows[].platform')?.source);
    expect(m.unbound.targets.filter((t) => t.required).map((t) => t.target)).toEqual(['rows[].assignee', 'rows[].risk', 'rows[].state']);
  });
});

describe('stage 1 guards', () => {
  const r: Resource = {
    id: 'things',
    label: 'Things',
    singular: 'Thing',
    kind: 'collection',
    path: '/things',
    scopeParams: [],
    idField: 'id',
    fields: [
      { path: 'id', label: 'Id', kind: 'id', type: 'string', nullable: false, required: true, sensitive: false },
      { path: 'api_token', label: 'API token', kind: 'text', type: 'string', nullable: false, required: true, sensitive: true, description: 'Token.' },
      { path: 'count', label: 'Count', kind: 'number', type: 'integer', nullable: false, required: true, sensitive: false },
    ],
    actions: [],
  };
  const c: ComponentContract = {
    name: 'Card',
    props: [
      { name: 'token', type: { kind: 'string' }, required: true, description: 'Token.' },
      { name: 'count', type: { kind: 'boolean' }, required: false },
    ],
    events: [{ name: 'onOpen', params: [], required: false }],
    sources: ['typescript'],
  };

  it('never binds secret-looking fields, even on a perfect name match', () => {
    const m = mapHeuristic(r, c);
    expect(m.bindings.some((b) => b.source === 'api_token')).toBe(false);
  });

  it('never binds across incompatible types', () => {
    expect(mapHeuristic(r, c).bindings.some((b) => b.target === 'count')).toBe(false);
  });

  it('binds no event when the resource has no item action', () => {
    expect(mapHeuristic(r, c).events).toEqual([]);
    expect(mapHeuristic(r, c).unbound.events).toEqual(['onOpen']);
  });

  it('picks the list shape from the array-of-objects prop', () => {
    expect(shapeOf(component('HostsTable'))).toMatchObject({ mode: 'list', dataProp: 'rows' });
    expect(shapeOf(component('RiskCard')).mode).toBe('record');
  });
});

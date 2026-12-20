// A fake gateway and session endpoint for wrapper tests (stubbed as global fetch).
import type { Resource } from '@facet/spec-parser';
import type { Kits } from '../preset';

const field = (path: string, kind = 'text') => ({ path, label: path, kind, type: 'string', nullable: false, required: true, sensitive: false }) as const;
export const resource = {
  id: 'hosts', label: 'Hosts', singular: 'Host', kind: 'collection', path: '/hosts', scopeParams: [],
  list: { operationId: 'listHosts', method: 'get', path: '/hosts', params: [], tags: [], deprecated: false, itemsPath: ['data'], pagination: { style: 'cursor', cursorParam: 'cursor', limitParam: 'limit' } },
  fields: [field('id', 'id'), field('hostname')], listFields: [field('id', 'id'), field('hostname')], idField: 'id', actions: [],
} as unknown as Resource;

export function Table({ rows }: { rows: { id: string; name: string }[] }) {
  return <ul>{rows.map((r) => <li key={r.id}>{r.name}</li>)}</ul>;
}
export const kits: Kits = { bundle: { library: 'test-ui', releases: { '1.0.0': { components: { Table }, css: '' } } } };

export interface Call { url: string; headers: Record<string, string>; body?: string }

export function fakeFetch(calls: Call[], opts: { mapped?: boolean } = {}) {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
    const u = new URL(url, 'http://page.test');
    if (u.pathname === '/api/session') return json(200, { token: 'tok', expiresAt: new Date(Date.now() + 600_000).toISOString(), gateway: 'http://gw.test' });
    if (u.pathname === '/v1/elements/halvard.hosts') return json(200, { element: 'halvard.hosts', decision: 'allow', rule: 'r', fields: { id: 'clear', hostname: 'clear' }, export: { allowed: false }, copy: { allowed: true }, upstream: 'halvard', resource });
    if (u.pathname === '/v1/elements/halvard.hosts/mapping') {
      return opts.mapped === false
        ? json(404, { error: 'not_found' })
        : json(200, { element: 'halvard.hosts', version: '1.0.0', current: true, library: { name: 'test-ui', version: '1.0.0' }, mappings: [{ resource: 'hosts', component: 'Table', mode: 'list', dataProp: 'rows', bindings: [{ target: 'rows[].id', source: 'id', confidence: 1, stage: 'heuristic', reasons: [] }, { target: 'rows[].name', source: 'hostname', confidence: 1, stage: 'heuristic', reasons: [] }], events: [], unbound: { targets: [], events: [] }, review: [] }] });
    }
    if (u.pathname === '/v1/upstreams/halvard/hosts') return json(200, { data: [{ id: 'h1', hostname: 'acme-ws-1' }], next_cursor: null });
    return json(404, { error: 'not_found' });
  };
}

export const until = async (fn: () => boolean, tick: (ms: number) => Promise<void>) => {
  for (let i = 0; i < 200 && !fn(); i++) await tick(5);
  return fn();
};

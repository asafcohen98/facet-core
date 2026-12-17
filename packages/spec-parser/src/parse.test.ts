import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { disambiguateActions, firstSentence, parseSpec, SpecError } from './parse';
import type { Action, ApiModel, Field, Resource } from './types';

const SPECS = join(import.meta.dirname, '..', '..', '..', 'specs');
const load = (f: string): unknown => JSON.parse(readFileSync(join(SPECS, f), 'utf8'));

const res = (m: ApiModel, id: string): Resource => {
  const r = m.resources.find((x) => x.id === id);
  if (r === undefined) throw new Error(`no resource ${id}: ${m.resources.map((x) => x.id).join(', ')}`);
  return r;
};
const field = (r: Resource, path: string): Field => {
  const f = r.fields.find((x) => x.path === path);
  if (f === undefined) throw new Error(`no field ${path} in ${r.id}`);
  return f;
};
const action = (r: Resource, method: string, path: string): Action => {
  const a = r.actions.find((x) => x.method === method && x.path === path);
  if (a === undefined) throw new Error(`no action ${method} ${path} in ${r.id}`);
  return a;
};

/** Minimal valid document with the given paths and schemas. */
const doc = (paths: object, schemas: object = {}, openapi = '3.1.0'): object => ({
  openapi,
  info: { title: 'T', version: '1' },
  paths,
  components: { schemas },
});
const ok = (schema: object): object => ({ '200': { description: 'ok', content: { 'application/json': { schema } } } });

describe('Halvard (fictional vendor, OpenAPI 3.1)', () => {
  const m = parseSpec(load('halvard.json'));

  it('finds one collection per resource with list, detail and actions', () => {
    expect(m.resources.map((r) => r.id)).toEqual(['alerts', 'hosts', 'users', 'vulnerabilities']);
    expect(m.stats).toMatchObject({ operations: 12, reads: 8, writes: 4, actions: 4 });
    expect(m.warnings).toEqual([]);
    for (const r of m.resources) {
      expect(r.kind).toBe('collection');
      expect(r.list?.itemsPath).toEqual(['data']);
      expect(r.list?.pagination).toEqual({ style: 'cursor', cursorParam: 'cursor', limitParam: 'limit' });
      expect(r.detail?.idParam).toBe('id');
      expect(r.idField).toBe('id');
    }
  });

  it('labels resources from the path', () => {
    expect(res(m, 'vulnerabilities')).toMatchObject({ label: 'Vulnerabilities', singular: 'Vulnerability' });
  });

  it('infers field kinds from the schema', () => {
    const hosts = res(m, 'hosts');
    expect(Object.fromEntries(hosts.fields.map((f) => [f.path, f.kind]))).toMatchObject({
      id: 'id',
      hostname: 'text',
      owner: 'email',
      risk_score: 'meter',
      ip: 'ip',
      status: 'badge',
      last_seen: 'time',
      open_alert_count: 'number',
      tags: 'list',
    });
    expect(field(hosts, 'status').enum).toEqual(['online', 'isolated']);
    expect(field(res(m, 'vulnerabilities'), 'published_at').kind).toBe('date');
  });

  it('merges allOf (HostDetail = Host + agent fields) for the detail view', () => {
    const paths = res(m, 'hosts').fields.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['hostname', 'risk_score', 'agent_version', 'open_alert_count', 'tags']));
    expect(field(res(m, 'hosts'), 'agent_version').required).toBe(true);
  });

  it('keeps the list item’s own fields apart from the detail record’s', () => {
    const list = (res(m, 'hosts').listFields ?? []).map((f) => f.path);
    expect(list).toEqual(expect.arrayContaining(['hostname', 'owner', 'tags']));
    expect(list).not.toContain('agent_version');
    expect(list).not.toContain('open_alert_count');
  });

  it('reads 3.1 nullable types', () => {
    const fix = field(res(m, 'vulnerabilities'), 'fix_version');
    expect(fix).toMatchObject({ nullable: true, type: 'string', kind: 'text' });
  });

  it('derives each action label and call from the same operation (principle 4)', () => {
    const isolate = action(res(m, 'hosts'), 'post', '/hosts/{id}/isolate');
    expect(isolate).toMatchObject({ operationId: 'isolateHost', label: 'Isolate host', verb: 'isolate', scope: 'item' });
    expect(isolate.label).toBe(isolate.summary);
    expect(isolate.body.map((f) => f.path)).toContain('reason');
  });

  it('defaults destructive verbs to approval and every other write to block (principle 3)', () => {
    const policies = m.resources.flatMap((r) => r.actions.map((a) => [a.operationId, a.policy, a.destructive]));
    expect(policies).toEqual([
      ['resolveAlert', 'block', false],
      ['isolateHost', 'approval', true],
      ['releaseHost', 'block', false],
      ['revokeUserSessions', 'approval', true],
    ]);
    for (const r of m.resources) for (const a of r.actions) expect(a.policyReason.length).toBeGreaterThan(10);
  });

  it('is deterministic and does not modify its input', () => {
    const input = load('halvard.json');
    const before = JSON.stringify(input);
    expect(parseSpec(input)).toEqual(parseSpec(load('halvard.json')));
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('Wazuh 5.0.0 (real, OpenAPI 3.0)', () => {
  const m = parseSpec(load('wazuh-5.0.0.json'));
  const agents = res(m, 'agents');

  it('parses all 100 operations', () => {
    expect(m.stats.operations).toBe(100);
    expect(m.warnings).toEqual([]);
  });

  it('finds the agent list inside the data.affected_items envelope with offset paging', () => {
    expect(agents.list?.itemsPath).toEqual(['data', 'affected_items']);
    expect(agents.list?.pagination).toMatchObject({ style: 'offset', offsetParam: 'offset', limitParam: 'limit' });
    expect(agents.detail).toBeUndefined();
    expect(agents.idField).toBe('id');
  });

  it('flattens nested objects into dot paths', () => {
    expect(field(agents, 'os.name').label).toBe('OS name');
    expect(field(agents, 'ip').kind).toBe('ip');
    expect(field(agents, 'status').kind).toBe('badge');
  });

  it('attaches bulk and item actions to agents', () => {
    expect(action(agents, 'delete', '/agents')).toMatchObject({ scope: 'collection', policy: 'approval', destructive: true });
    expect(action(agents, 'put', '/agents/{agent_id}/restart')).toMatchObject({ scope: 'item', verb: 'restart', policy: 'block' });
    expect(action(agents, 'put', '/agents/{agent_id}/group/{group_id}').scope).toBe('item');
  });

  it('keeps enrollment tokens as their own resource with a revoke that needs approval', () => {
    const tokens = res(m, 'agents.enrollment-tokens');
    expect(action(tokens, 'delete', '/agents/enrollment-tokens/{token_id}').policy).toBe('approval');
    expect(action(tokens, 'post', '/agents/enrollment-tokens').policy).toBe('block');
  });

  it('treats non-list reads as singletons', () => {
    expect(res(m, 'agents.summary.status').kind).toBe('singleton');
  });
});

describe('DefectDojo 3.6.100 (real, OpenAPI 3.0.3, 371 operations)', () => {
  const m = parseSpec(load('defectdojo-3.6.100.json'));
  const findings = res(m, 'api.v2.findings');

  it('parses every operation', () => {
    expect(m.stats).toMatchObject({ operations: 371, reads: 155, writes: 216 });
    expect(m.warnings).toEqual([]);
  });

  it('finds the DRF results envelope and limit/offset paging', () => {
    expect(findings.list?.itemsPath).toEqual(['results']);
    expect(findings.list?.pagination).toMatchObject({ style: 'offset', offsetParam: 'offset', limitParam: 'limit' });
    expect(findings.detail?.idParam).toBe('id');
  });

  it('shows severity as text, because the spec gives it no enum (a mapping job for M4)', () => {
    expect(field(findings, 'severity').kind).toBe('text');
    expect(field(findings, 'title').kind).toBe('text');
  });

  it('labels actions without summaries from the path', () => {
    expect(action(findings, 'post', '/api/v2/findings/{id}/close/').label).toBe('Close finding');
    expect(action(res(m, 'api.v2.products'), 'post', '/api/v2/products/{id}/generate_report/').label).toBe('Generate report');
    expect(action(findings, 'delete', '/api/v2/findings/{id}/').policy).toBe('approval');
  });

  it('describes multipart bodies (scan import)', () => {
    const imp = m.resources.flatMap((r) => r.actions).find((a) => a.path === '/api/v2/import-scan/');
    expect(imp?.body.map((f) => f.path)).toEqual(expect.arrayContaining(['scan_type', 'file', 'product_name']));
  });
});

describe('Keycloak 26.8.3 (large real public spec, 415 operations)', () => {
  const m = parseSpec(load('keycloak-26.8.3.json'));

  it('parses every operation without warnings', () => {
    expect(m.stats).toMatchObject({ operations: 415, reads: 210, writes: 205 });
    expect(m.warnings).toEqual([]);
    expect(m.stats.collections).toBeGreaterThan(100);
  });

  it('scopes realm resources by their realm parameter', () => {
    const users = res(m, 'admin.realms.users');
    expect(users.scopeParams).toEqual(['realm']);
    expect(users.list?.itemsPath).toEqual([]);
    expect(users.list?.pagination).toMatchObject({ style: 'offset', offsetParam: 'first', limitParam: 'max' });
    expect(users.detail?.idParam).toBe('user-id');
    expect(users.idField).toBe('id');
    expect(field(users, 'email').kind).toBe('email');
  });

  it('cuts concatenated summaries to a usable label and flags logout as destructive', () => {
    const users = res(m, 'admin.realms.users');
    expect(action(users, 'post', '/admin/realms/{realm}/users').label).toBe('Create a new user');
    expect(action(users, 'post', '/admin/realms/{realm}/users/{user-id}/logout')).toMatchObject({ policy: 'approval' });
  });

  it('keeps resource labels unique within the API', () => {
    const labels = m.resources.map((r) => r.label);
    expect(new Set(labels).size).toBe(labels.length);
    const ids = m.resources.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(res(m, 'admin.realms.clients.protocol-mappers.models').label).toBe('Client protocol mapper models');
  });
});

describe('every real spec', () => {
  it.each(['halvard.json', 'wazuh-5.0.0.json', 'defectdojo-3.6.100.json', 'keycloak-26.8.3.json'])(
    '%s parses in under a second and every write has a policy',
    (f) => {
      const spec = load(f);
      const t0 = performance.now();
      const m = parseSpec(spec);
      expect(performance.now() - t0).toBeLessThan(1000);
      const actions = m.resources.flatMap((r) => r.actions);
      expect(actions.length).toBe(m.stats.writes);
      for (const a of actions) {
        expect(['approval', 'block']).toContain(a.policy);
        expect(a.label.length).toBeGreaterThan(0);
        if (a.method === 'delete') expect(a.policy).toBe('approval');
      }
      expect(new Set(actions.map((a) => a.operationId)).size).toBe(actions.length);
    },
  );
});

describe('schema edge cases', () => {
  it('rejects Swagger 2.0 and non-documents with a clear error', () => {
    expect(() => parseSpec({ swagger: '2.0', paths: {} })).toThrow(SpecError);
    expect(() => parseSpec({ swagger: '2.0', paths: {} })).toThrow(/Swagger 2\.0 is not supported/);
    expect(() => parseSpec('nope')).toThrow(/Not an OpenAPI document/);
    expect(() => parseSpec({ openapi: '4.0.0', paths: {} })).toThrow(/Unsupported/);
    expect(() => parseSpec({ openapi: '3.0.0' })).toThrow(/no "paths"/);
  });

  it('survives circular references', () => {
    const m = parseSpec(
      doc(
        { '/groups': { get: { responses: ok({ type: 'array', items: { $ref: '#/components/schemas/Group' } }) } } },
        {
          Group: {
            type: 'object',
            properties: { id: { type: 'string' }, parent: { $ref: '#/components/schemas/Group' }, children: { type: 'array', items: { $ref: '#/components/schemas/Group' } } },
          },
        },
      ),
    );
    const groups = res(m, 'groups');
    // Expansion stops at the first repeat of the same schema; it is shown as an object, not followed.
    expect(groups.fields.map((f) => [f.path, f.kind])).toEqual([
      ['id', 'id'],
      ['parent', 'object'],
      ['children', 'object'],
    ]);
  });

  it('reads 3.0 nullable next to allOf, and 3.1 anyOf with null', () => {
    const m = parseSpec(
      doc(
        {
          '/things': {
            get: {
              responses: ok({
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    owner: { nullable: true, allOf: [{ $ref: '#/components/schemas/Name' }] },
                    seen: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
                    level: { type: 'string', enum: ['low', 'high', null] },
                    score: { type: 'number', minimum: 0, exclusiveMaximum: 100 },
                  },
                },
              }),
            },
          },
        },
        { Name: { type: 'string', description: 'A name' } },
        '3.0.3',
      ),
    );
    const things = res(m, 'things');
    expect(field(things, 'owner')).toMatchObject({ nullable: true, type: 'string', description: 'A name' });
    expect(field(things, 'seen')).toMatchObject({ nullable: true, kind: 'time' });
    expect(field(things, 'level')).toMatchObject({ nullable: true, kind: 'badge', enum: ['low', 'high'] });
    expect(field(things, 'score').kind).toBe('meter');
  });

  it('folds oneOf alternatives into optional fields', () => {
    const m = parseSpec(
      doc({
        '/events': {
          get: {
            responses: ok({
              type: 'array',
              items: { oneOf: [{ type: 'object', required: ['a'], properties: { a: { type: 'string' } } }, { type: 'object', properties: { b: { type: 'integer' } } }] },
            }),
          },
        },
      }),
    );
    expect(res(m, 'events').fields.map((f) => [f.path, f.required])).toEqual([
      ['a', false],
      ['b', false],
    ]);
  });

  it('lets $ref siblings override the target (3.1)', () => {
    const m = parseSpec(
      doc(
        { '/x': { get: { responses: ok({ type: 'array', items: { type: 'object', properties: { n: { $ref: '#/components/schemas/N', description: 'Local text' } } } }) } } },
        { N: { type: 'string', description: 'Shared text' } },
      ),
    );
    expect(field(res(m, 'x'), 'n').description).toBe('Local text');
  });

  it('warns on external and unresolvable refs instead of crashing', () => {
    const m = parseSpec(
      doc({
        '/a': { get: { responses: ok({ type: 'array', items: { type: 'object', properties: { e: { $ref: 'other.yaml#/X' }, u: { $ref: '#/components/schemas/Missing' } } } }) } },
      }),
    );
    expect(m.warnings).toEqual(['External $ref not supported: other.yaml#/X', 'Unresolvable $ref: #/components/schemas/Missing']);
    expect(res(m, 'a').fields.map((f) => f.path)).toEqual(['e', 'u']);
  });

  it('resolves JSON pointer escapes in refs', () => {
    const m = parseSpec({
      openapi: '3.1.0',
      info: { title: 't', version: '1' },
      paths: { '/a/b': { get: { responses: ok({ type: 'array', items: { type: 'object', properties: { k: { type: 'string' } } } }) } } },
      'x-copy': { $ref: '#/paths/~1a~1b' },
    });
    expect(res(m, 'a.b').fields.map((f) => f.path)).toEqual(['k']);
  });

  it('merges path-level parameters with operation overrides', () => {
    const m = parseSpec(
      doc({
        '/orgs/{org}/items': {
          parameters: [
            { name: 'org', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' }, description: 'path level' },
          ],
          get: {
            parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' }, description: 'op level' }, { name: 'page', in: 'query', schema: { type: 'integer' } }],
            responses: ok({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }),
          },
        },
      }),
    );
    const items = res(m, 'orgs.items');
    expect(items.scopeParams).toEqual(['org']);
    expect(items.list?.params.map((p) => [p.name, p.field.description])).toEqual([
      ['org', undefined],
      ['limit', 'op level'],
      ['page', undefined],
    ]);
    expect(items.list?.pagination).toEqual({ style: 'page', pageParam: 'page', sizeParam: 'limit' });
  });

  it('synthesises unique operation ids when the spec has none', () => {
    const m = parseSpec(
      doc({
        '/a': { get: { responses: ok({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }) }, post: { responses: {} } },
        '/a/{id}': { delete: { responses: {} } },
      }),
    );
    const a = res(m, 'a');
    expect(a.list?.operationId).toBe('getA');
    expect(a.actions.map((x) => x.operationId)).toEqual(['postA', 'deleteAByID']);
  });

  it('gives writes with no readable collection their own resource', () => {
    const m = parseSpec(doc({ '/jobs/{id}/cancel': { post: { summary: 'Cancel a job', responses: {} } } }));
    const jobs = res(m, 'jobs');
    expect(jobs.list).toBeUndefined();
    expect(jobs.actions[0]).toMatchObject({ label: 'Cancel a job', scope: 'item', policy: 'block' });
  });

  it('marks secret-looking fields sensitive', () => {
    const m = parseSpec(
      doc({
        '/creds': {
          get: {
            responses: ok({
              type: 'array',
              items: { type: 'object', properties: { name: { type: 'string' }, apiKey: { type: 'string' }, pw: { type: 'string', format: 'password' }, w: { type: 'string', writeOnly: true } } },
            }),
          },
        },
      }),
    );
    expect(res(m, 'creds').fields.filter((f) => f.sensitive).map((f) => f.path)).toEqual(['apiKey', 'pw', 'w']);
  });
});

describe('firstSentence', () => {
  it.each([
    ['Isolate host', 'Isolate host'],
    ['Get users Returns a stream of users, filtered', 'Get users'],
    ['Create a new user Username must be unique.', 'Create a new user'],
    ['Set up a new password for the user.', 'Set up a new password for the user'],
    ['List alerts. Newest first.', 'List alerts'],
    ['Get alerts for MITRE technique', 'Get alerts for MITRE technique'],
  ])('%s → %s', (input, out) => {
    expect(firstSentence(input)).toBe(out);
  });
});

describe('action labels are unique on every element (principle 4)', () => {
  it.each(['halvard.json', 'wazuh-5.0.0.json', 'defectdojo-3.6.100.json', 'keycloak-26.8.3.json'])('%s', (file) => {
    const clashes: string[] = [];
    for (const r of parseSpec(load(file)).resources) {
      const seen = new Set<string>();
      for (const a of r.actions) {
        const k = `${a.scope}|${a.label.toLowerCase()}`;
        if (seen.has(k)) clashes.push(`${r.id}: ${a.label}`);
        seen.add(k);
      }
    }
    expect(clashes).toEqual([]);
  });

  const act = (method: Action['method'], path: string, label: string): Action => ({
    operationId: `${method}${path}`, method, path, label, verb: 'update', scope: 'item', destructive: false,
    policy: 'block', policyReason: '', body: [], bodyRequired: false, params: [], tags: [], deprecated: false,
  });
  it('PUT and PATCH become Replace and Update; other clashes take their path segment', () => {
    const out = disambiguateActions([
      act('put', '/findings/{id}', 'Update finding'),
      act('patch', '/findings/{id}', 'Update finding'),
      act('post', '/findings/{id}/tags', 'Remove tags'),
      act('put', '/findings/{id}/remove_tags', 'Remove tags'),
      act('post', '/x', 'Go'),
    ]).map((a) => a.label);
    expect(out).toEqual(['Replace finding', 'Update finding', 'Remove tags (tags)', 'Remove tags (remove tags)', 'Go']);
  });
  it('falls back to the method when the paths match too', () => {
    expect(disambiguateActions([act('post', '/a', 'Run'), act('put', '/a', 'Run')]).map((a) => a.label)).toEqual(['Run (POST)', 'Run (PUT)']);
  });
});

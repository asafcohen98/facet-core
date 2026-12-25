// Connecting APIs other than a local OpenAPI 3 file: the description fetched from the running service
// (`auto`), a GraphQL API called end to end, and a BFF and a third-party API next to the main one.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRestBackend, routeBackends } from '@facet/adapters';
import { checkManifest, generateManifest, loadApiDescription, loadManifest } from '@facet/manifest';
import { buildSchema, graphql, introspectionFromSchema } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchDescription, resolveApiSources } from './api-sources';
import { backendFromEnv, otherBackendsFromEnv } from './config';
import { parseStack, stackEnv, describeStack } from './stack';

const fixture = (name: string) => readFileSync(new URL(`../../manifest/fixtures/${name}`, import.meta.url), 'utf8');
const ctx = { tenantId: 'northwind', userId: 'sam@northwind' };
type Json = Record<string, unknown>;

/** A fetch that answers from a table of URL → [status, body], and records what it was asked. */
function fakeFetch(routes: Record<string, [number, string]>) {
  const calls: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
    const r = routes[url] ?? [404, 'not found'];
    return new Response(r[1], { status: r[0] });
  }) as typeof fetch;
  return { f, calls };
}

describe('the description from the running service', () => {
  const spec = fixture('alerts.openapi.yaml');

  it('auto finds it at the path its framework serves it on, past pages that are not one', async () => {
    const { f, calls } = fakeFetch({
      'https://api.watchpost.example/svc/openapi.json': [200, '<html>docs</html>'],
      'https://api.watchpost.example/svc/v3/api-docs': [200, spec],
    });
    const r = await fetchDescription('auto', { url: 'https://api.watchpost.example/svc', graphql: false, auth: { kind: 'service-key', key: 'k1' } }, { fetchImpl: f });
    expect(r.from).toBe('https://api.watchpost.example/svc/v3/api-docs');
    expect(calls.map((c) => c.url)).toEqual(['https://api.watchpost.example/svc/openapi.json', 'https://api.watchpost.example/svc/openapi.yaml', 'https://api.watchpost.example/svc/v3/api-docs']);
    // The API's own key goes to the API's own address.
    expect(calls.every((c) => c.headers.authorization === 'Bearer k1')).toBe(true);
  });

  it('never sends the API key to a description hosted elsewhere', async () => {
    const { f, calls } = fakeFetch({ 'https://specs.example.org/alerts.yaml': [200, spec] });
    await fetchDescription('https://specs.example.org/alerts.yaml', { url: 'https://api.watchpost.example', graphql: false, auth: { kind: 'service-key', key: 'k1' } }, { fetchImpl: f });
    expect(calls[0]?.headers.authorization).toBeUndefined();
  });

  it('says where it looked when nothing answers', async () => {
    const { f } = fakeFetch({});
    await expect(fetchDescription('auto', { url: 'https://api.watchpost.example', graphql: false, auth: { kind: 'none' } }, { fetchImpl: f })).rejects.toThrow(/no OpenAPI document found under https:\/\/api\.watchpost\.example \(tried \/openapi\.json, .*\/v3\/api-docs/);
  });

  it('rewrites the settings to a file the proxy reads, Swagger 2.0 turned into OpenAPI 3', async () => {
    const { f } = fakeFetch({ 'https://db.example.com/rest/v1/': [200, fixture('alerts.swagger2.yaml')] });
    const env: Record<string, string | undefined> = { CORDON_BACKEND_URL: 'https://db.example.com/rest/v1', CORDON_BACKEND_OPENAPI: 'auto', FACET_OPENAPI: 'auto', CORDON_BACKEND_AUTH: 'none' };
    const found = await resolveApiSources(env, { fetchImpl: f, dir: mkdtempSync(join(tmpdir(), 'cordon-test-')) });
    expect(found).toEqual([{ name: 'main', source: 'auto', kind: 'swagger2', operations: 7 }]);
    expect(env.CORDON_BACKEND_OPENAPI).toMatch(/main-[0-9a-f]{12}\.json$/);
    expect(env.CORDON_BACKEND_SPEC_SOURCE).toBe('auto');
    const b = backendFromEnv(env, ['listAlerts', 'resolveAlert']);
    expect(b.ops.resolveAlert).toEqual({ method: 'POST', path: '/v2/alerts/{alertId}/resolve', body: ['resolution', 'note'] });
    expect(checkManifest(loadManifest(generateManifest(loadApiDescription(readFileSync(env.FACET_OPENAPI ?? '', 'utf8')).doc).yaml), loadApiDescription(readFileSync(env.FACET_OPENAPI ?? '', 'utf8')).doc)).toEqual([]);
  });
});

// ---- A GraphQL API, called for real ----------------------------------------------------------------------

const schema = buildSchema(fixture('alerts.graphql'));
const alerts = [
  { id: 'a1', title: 'Impossible travel', severity: 'high', status: 'open', assignee_email: 'kim@northwind', source_ip: '203.0.113.7', created_at: '2026-12-24T09:00:00Z', tags: ['identity'] },
  { id: 'a2', title: 'New admin', severity: 'medium', status: 'investigating', assignee_email: null, source_ip: null, created_at: '2026-12-24T10:00:00Z', tags: [] },
];
const seen: { headers: IncomingHttpHeaders; variables: unknown; operationName: unknown }[] = [];
const root = {
  alerts: ({ severity }: { severity?: string }) => ({ nodes: alerts.filter((a) => severity === undefined || a.severity === severity), totalCount: alerts.length }),
  alert: ({ alertId }: { alertId: string }) => alerts.find((a) => a.id === alertId) ?? null,
  resolveAlert: ({ alertId, input }: { alertId: string; input: { resolution: string } }) => {
    const a = alerts.find((x) => x.id === alertId);
    if (a === undefined) throw new Error('no such alert');
    if (input.resolution === 'duplicate' && a.status === 'open') throw new Error('an open alert cannot be a duplicate');
    a.status = 'resolved';
    return a;
  },
  assignAlert: ({ alertId, assignee }: { alertId: string; assignee: string }) => ({ ...(alerts.find((x) => x.id === alertId) ?? {}), assignee_email: assignee }),
};
const server = createServer((req, res) => {
  let text = '';
  req.on('data', (c: Buffer) => (text += c.toString()));
  req.on('end', () => {
    const { query, variables, operationName } = JSON.parse(text) as { query: string; variables?: Json; operationName?: string };
    seen.push({ headers: req.headers, variables, operationName });
    void graphql({ schema, source: query, rootValue: root, ...(variables === undefined ? {} : { variableValues: variables }) }).then((r) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(r));
    });
  });
});
let endpoint = '';
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/graphql`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('a GraphQL API', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cordon-gql-'));
  const schemaFile = join(dir, 'schema.graphql');
  writeFileSync(schemaFile, fixture('alerts.graphql'));

  it('lists, reads one record, and runs an action, through the same backend adapter as REST', async () => {
    const env = { CORDON_BACKEND_URL: endpoint, CORDON_BACKEND_GRAPHQL: schemaFile, CORDON_BACKEND_AUTH: 'service-key', CORDON_BACKEND_SERVICE_KEY: 'gql-key' };
    const backend = createRestBackend(backendFromEnv(env, ['alerts', 'alert', 'resolveAlert', 'assignAlert']));
    const list = await backend.read('alerts', { severity: 'high' }, ctx) as Json[];
    expect(list.map((a) => a.id)).toEqual(['a1']);
    expect(seen.at(-1)).toMatchObject({ variables: { severity: 'high' }, operationName: 'Cordon_alerts', headers: { authorization: 'Bearer gql-key', 'x-tenant-id': 'northwind', 'x-user-id': 'sam@northwind' } });
    // Cordon passes the record's id as `id`; the schema calls it alertId.
    expect(await backend.read('alert', { id: 'a2' }, ctx)).toMatchObject({ id: 'a2', title: 'New admin' });
    await expect(backend.read('alert', { id: 'nope' }, ctx)).rejects.toMatchObject({ code: 'not_found' });

    const refused = await backend.execute('resolveAlert', { id: 'a1', resolution: 'duplicate' }, { ...ctx, idempotencyKey: 'k-1' });
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.body)).toContain('an open alert cannot be a duplicate');
    const done = await backend.execute('resolveAlert', { id: 'a1', resolution: 'true_positive', note: 'confirmed' }, { ...ctx, idempotencyKey: 'k-2' });
    expect(done).toMatchObject({ ok: true, body: { id: 'a1', status: 'resolved' } });
    // The action's inputs go inside the mutation's input object; the id fills its id argument.
    expect(seen.at(-1)).toMatchObject({ variables: { alertId: 'a1', input: { resolution: 'true_positive', note: 'confirmed' } }, headers: { 'idempotency-key': 'k-2' } });
    expect(await backend.execute('assignAlert', { id: 'a2', assignee: 'lee@northwind' }, ctx)).toMatchObject({ ok: true, body: { assignee_email: 'lee@northwind' } });
    expect(seen.at(-1)?.variables).toEqual({ alertId: 'a2', assignee: 'lee@northwind' });
  });

  it('introspects the endpoint itself with graphql: auto', async () => {
    const env: Record<string, string | undefined> = { CORDON_BACKEND_URL: endpoint, CORDON_BACKEND_GRAPHQL: 'auto', CORDON_BACKEND_AUTH: 'none' };
    const found = await resolveApiSources(env, { dir });
    expect(found).toEqual([{ name: 'main', source: 'auto', kind: 'graphql', operations: 4 }]);
    expect(env.CORDON_BACKEND_GRAPHQL).toBeUndefined();
    expect(env.CORDON_BACKEND_SPEC_KIND).toBe('graphql');
    const backend = createRestBackend(backendFromEnv(env, ['alerts']));
    expect(((await backend.read('alerts', {}, ctx)) as Json[]).length).toBe(2);
    expect(introspectionFromSchema(schema).__schema.queryType?.name).toBe('Query');
  });
});

// ---- A BFF and a third-party API next to the main one ----------------------------------------------------

describe('several APIs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cordon-apis-'));
  const mainFile = join(dir, 'alerts.yaml');
  writeFileSync(mainFile, fixture('alerts.openapi.yaml'));
  const thirdParty = 'paths:\n  /v1/customers/{id}:\n    get:\n      operationId: getCustomer\n      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]\n      responses: { "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string }, email: { type: string } } } } } } }\n';

  it('reads each one\'s description, names their operations apart, and keeps who asks from the third party', async () => {
    const { f, calls } = fakeFetch({
      'https://app.example.com/bff/openapi.json': [200, fixture('alerts.swagger2.yaml')],
      'https://specs.example.org/payments.yaml': [200, thirdParty],
      'https://app.example.com/bff/v2/alerts': [200, JSON.stringify([{ id: 'b1' }])],
      'https://api.payments.example/v1/customers/c9': [200, JSON.stringify({ id: 'c9', email: 'x@y' })],
    });
    const stack = parseStack(`
version: 1
product: Watchpost
api: { url: "https://api.watchpost.example", openapi: "${mainFile}", auth: { kind: none } }
apis:
  - { name: bff, url: "https://app.example.com/bff", openapi: auto, identity: true, auth: { kind: service-key, key: "\${BFF_KEY}" } }
  - { name: payments, url: "https://api.payments.example", openapi: "https://specs.example.org/payments.yaml", auth: { kind: service-key, key: "\${PAYMENTS_KEY}" } }
`);
    const env: Record<string, string | undefined> = stackEnv(stack, { BFF_KEY: 'bff-secret', PAYMENTS_KEY: 'pay-secret' });
    expect(JSON.parse(env.CORDON_APIS ?? '[]')).toMatchObject([{ name: 'bff', auth: { key: 'bff-secret' } }, { name: 'payments', identity: false, auth: { key: 'pay-secret' } }]);

    const found = await resolveApiSources(env, { fetchImpl: f, dir });
    expect(found.map((a) => [a.name, a.kind, a.operations])).toEqual([['main', 'openapi', 7], ['bff', 'swagger2', 7], ['payments', 'openapi', 1]]);
    // The key of the payments API never went to where its description is hosted.
    expect(calls.find((c) => c.url.startsWith('https://specs.example.org'))?.headers.authorization).toBeUndefined();

    // One document for the contract check: every API's operations, the others' named name.operationId.
    const all = JSON.parse(readFileSync(env.FACET_OPENAPI ?? '', 'utf8')) as Json;
    const ids = Object.values(all.paths as Record<string, Json>).flatMap((pi) => Object.values(pi).map((o) => (o as Json).operationId)).filter(Boolean);
    expect(ids).toEqual(expect.arrayContaining(['listAlerts', 'bff.listAlerts', 'payments.getCustomer']));
    expect(Object.keys(all.paths as Json)).toEqual(expect.arrayContaining(['/v2/alerts', '/bff/v2/alerts', '/v1/customers/{id}']));

    const called = ['listAlerts', 'bff.listAlerts', 'payments.getCustomer'];
    const backend = routeBackends(
      createRestBackend({ ...backendFromEnv(env, called), fetch: f }),
      Object.fromEntries(otherBackendsFromEnv(env, called).map((b) => [b.name, createRestBackend({ ...b.options, fetch: f })])),
    );
    expect(await backend.read('bff.listAlerts', {}, ctx)).toEqual([{ id: 'b1' }]);
    const toBff = calls.at(-1);
    expect(toBff?.headers).toMatchObject({ authorization: 'Bearer bff-secret', 'x-tenant-id': 'northwind', 'x-user-id': 'sam@northwind' });
    expect(await backend.read('payments.getCustomer', { id: 'c9' }, ctx)).toEqual({ id: 'c9', email: 'x@y' });
    const toPayments = calls.at(-1);
    expect(toPayments?.headers.authorization).toBe('Bearer pay-secret');
    expect(toPayments?.headers['x-tenant-id']).toBeUndefined();
    expect(toPayments?.headers['x-user-id']).toBeUndefined();

    // The Stack page lists them, with which ones are not told who asks; no secret on it.
    const view = describeStack(env);
    const api = view.parts.find((p) => p.id === 'api');
    expect(api?.facts).toMatchObject({ 'API bff': 'https://app.example.com/bff', 'API payments': 'https://api.payments.example (not told who asks)' });
    expect(JSON.stringify(view)).not.toMatch(/secret/);
  });

  it('refuses a manifest that calls an operation another API does not offer', () => {
    const env = { CORDON_APIS: JSON.stringify([{ name: 'payments', url: 'https://api.payments.example', ops: join(dir, 'ops.yaml'), auth: { kind: 'none' } }]) };
    writeFileSync(join(dir, 'ops.yaml'), 'ops:\n  getCustomer: { method: GET, path: "/v1/customers/{id}" }\n');
    expect(() => otherBackendsFromEnv(env, ['payments.getCustomer', 'payments.refund'])).toThrow(/operations of payments that its API does not offer: refund/);
    // The main API is not asked for the other API's operations.
    expect(() => backendFromEnv({ ...env, CORDON_BACKEND_OPENAPI: mainFile, CORDON_BACKEND_AUTH: 'none' }, ['listAlerts', 'payments.getCustomer'])).not.toThrow();
  });

  it('takes one description per API in cordon.yaml', () => {
    expect(() => parseStack('version: 1\nproduct: X\napi: { url: "https://a.example", openapi: a.yaml, graphql: s.graphql, auth: { kind: none } }\n')).toThrow(/give one of openapi, graphql or ops/);
    expect(() => parseStack('version: 1\nproduct: X\napi: { url: "https://a.example", auth: { kind: none } }\napis: [{ name: x, url: "https://b.example", auth: { kind: none } }]\n')).toThrow(/give one of openapi, graphql or ops/);
    expect(() => parseStack('version: 1\nproduct: X\napi: { url: "https://a.example", auth: { kind: none } }\napis: [{ name: x, url: "https://b.example", openapi: auto, auth: { kind: service-key, key: plain-text } }]\n')).toThrow(/secret goes in as an/);
  });
});

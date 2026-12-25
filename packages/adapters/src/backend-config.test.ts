// Backend from configuration: operations read from the billing API's own OpenAPI file match the
// hand-written map, a YAML ops file is checked, and OAuth client credentials are fetched once and reused.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BILLING_REST_OPS, clientCredentialsAuth, createRestBackend, opsFromOpenApi, opsFromYaml } from './index';

const openapi = readFileSync(fileURLToPath(new URL('../../../apps/billing-api/openapi.yaml', import.meta.url)), 'utf8');

describe('operations from configuration', () => {
  it('reads every operation from the OpenAPI file, the same as the hand-written map', () => {
    expect(opsFromOpenApi(openapi)).toEqual(BILLING_REST_OPS);
  });

  it('reads a YAML ops file and refuses a bad one', () => {
    expect(opsFromYaml('ops:\n  getTicket: { method: GET, path: "/tickets/{id}" }\n  closeTicket: { method: POST, path: "/tickets/{id}/close", body: [reason] }\n'))
      .toEqual({ getTicket: { method: 'GET', path: '/tickets/{id}' }, closeTicket: { method: 'POST', path: '/tickets/{id}/close', body: ['reason'] } });
    expect(() => opsFromYaml('ops:\n  x: { method: TRACE, path: "/a" }\n')).toThrow('backend ops file');
    expect(() => opsFromYaml('ops:\n  x: { method: GET, path: "https://evil.example/a" }\n')).toThrow('backend ops file');
    expect(() => opsFromOpenApi('openapi: 3.1.0\n')).toThrow('no paths');
  });
});

describe('OAuth client credentials to the backend', () => {
  let server: Server;
  let base: string;
  let tokensIssued = 0;
  const seen: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/oauth/token') {
          const ok = req.headers.authorization === `Basic ${Buffer.from('cordon:sec').toString('base64')}` && new URLSearchParams(body).get('grant_type') === 'client_credentials';
          if (!ok) { res.statusCode = 401; res.end('{}'); return; }
          tokensIssued++;
          res.end(JSON.stringify({ access_token: `t${String(tokensIssued)}`, expires_in: 60 }));
          return;
        }
        seen.push(`${req.headers.authorization ?? ''} ${String(req.headers['x-org'])}`);
        res.end(JSON.stringify({ id: 'T-1' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('gets one token, reuses it until it is about to expire, and sends the tenant in the header the backend wants', async () => {
    let now = 0;
    const backend = createRestBackend({
      baseUrl: base, ops: { getTicket: { method: 'GET', path: '/tickets/{id}' } }, tenantHeader: 'x-org',
      auth: clientCredentialsAuth({ tokenUrl: `${base}/oauth/token`, clientId: 'cordon', clientSecret: 'sec', clock: () => now }),
    });
    const ctx = { tenantId: 'northwind', userId: 'sam' };
    await Promise.all([backend.read('getTicket', { id: 'T-1' }, ctx), backend.read('getTicket', { id: 'T-1' }, ctx)]);
    expect(tokensIssued).toBe(1);
    now = 31_000; // 60 s token, refreshed 30 s early
    await backend.read('getTicket', { id: 'T-1' }, ctx);
    expect(tokensIssued).toBe(2);
    expect(seen).toEqual(['Bearer t1 northwind', 'Bearer t1 northwind', 'Bearer t2 northwind']);
  });

  it('fails the call, not open, when the token endpoint refuses', async () => {
    const backend = createRestBackend({ baseUrl: base, ops: { getTicket: { method: 'GET', path: '/tickets/{id}' } }, auth: clientCredentialsAuth({ tokenUrl: `${base}/oauth/token`, clientId: 'cordon', clientSecret: 'wrong' }) });
    await expect(backend.read('getTicket', { id: 'T-1' }, { tenantId: 'northwind', userId: 'sam' })).rejects.toThrow('token endpoint answered 401');
  });
});

describe('a key in the API own header', () => {
  it('goes as Bearer by default, in the named header otherwise, and never in one Cordon sets itself', async () => {
    const { serviceKeyAuth: key } = await import('./backend-config');
    expect(await key('k1').headers({ tenantId: 't', userId: 'u' })).toEqual({ authorization: 'Bearer k1' });
    expect(await key('k1', 'X-Api-Key').headers({ tenantId: 't', userId: 'u' })).toEqual({ 'x-api-key': 'k1' });
    expect(() => key('k1', 'X-Tenant-Id')).toThrow(/header/);
    expect(() => key('k1', 'bad header')).toThrow(/header/);
  });
});

describe('a request body made of allOf parts', () => {
  it('allows the keys of every part', async () => {
    const { opsFromOpenApi } = await import('./backend-config');
    const ops = opsFromOpenApi({ openapi: '3.0.0', components: { schemas: { A: { type: 'object', properties: { title: { type: 'string' } } } } }, paths: { '/p/{id}': { post: { operationId: 'update', requestBody: { content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/A' }, { type: 'object', properties: { subtitle: { type: 'string' } } }] } } } } } } } });
    expect([...(ops.update?.body ?? [])].sort()).toEqual(['subtitle', 'title']);
  });
});

describe('an API that takes form fields only, as Stripe does', () => {
  const spec = { openapi: '3.0.0', paths: {
    '/v1/charges': { get: { operationId: 'GetCharges', requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: {} } } } } } },
    '/v1/charges/{charge}/refund': { post: { operationId: 'PostChargesChargeRefund', requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: { amount: { type: 'integer' }, reason: { type: 'string' } } } } } } } },
  } };

  it('sends writes as form fields, and never a body on a read', async () => {
    const { opsFromOpenApi } = await import('./backend-config');
    const { createRestBackend } = await import('./rest');
    const ops = opsFromOpenApi(spec);
    expect(ops.PostChargesChargeRefund).toMatchObject({ form: true, body: ['amount', 'reason'] });
    const seen: { method: string; type: string | null; body: string | undefined }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      seen.push({ method: String(init.method), type: new Headers(init.headers).get('content-type'), body: init.body as string | undefined });
      return new Response(url.pathname.endsWith('/refund') ? '{"id":"re_1"}' : '{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const b = createRestBackend({ baseUrl: 'http://stripe.local', serviceKey: 'sk_test', ops, fetch: fake, sendIdentity: false });
    await b.read('GetCharges', {}, { tenantId: 't', userId: 'u' });
    await b.execute('PostChargesChargeRefund', { charge: 'ch_1', amount: 50 }, { tenantId: 't', userId: 'u' });
    expect(seen[0]).toEqual({ method: 'GET', type: null, body: undefined });
    expect(seen[1]).toEqual({ method: 'POST', type: 'application/x-www-form-urlencoded', body: 'amount=50' });
  });
});

describe('GraphQL mutations that answer with their own errors', () => {
  it('fail when the payload lists errors, and send only the input object\'s own fields', async () => {
    const { createRestBackend } = await import('./rest');
    const bodies: { variables: Record<string, unknown> }[] = [];
    const answers = [{ data: { productUpdate: { product: null, errors: [{ field: 'name', message: 'too long' }] } } }, { data: { productUpdate: { product: { id: 'P1' }, errors: [] } } }];
    const fake = (async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as { variables: Record<string, unknown> });
      return new Response(JSON.stringify(answers.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const graphql = { kind: 'mutation' as const, field: 'productUpdate', document: 'mutation X($id: ID, $input: ProductInput!) { productUpdate(id: $id, input: $input) { product { id } errors { field message } } }', args: ['id', 'input'], idArg: 'id', input: 'input', inputFields: ['name'] };
    const b = createRestBackend({ baseUrl: 'http://saleor.local/graphql/', serviceKey: 'k', ops: { productUpdate: { method: 'POST', path: '', graphql } }, fetch: fake });
    const bad = await b.execute('productUpdate', { id: 'P1', name: 'x'.repeat(300), search: 'Juice' }, { tenantId: 't', userId: 'u' });
    expect(bad).toMatchObject({ ok: false, status: 422 });
    const good = await b.execute('productUpdate', { id: 'P1', name: 'Apple', search: 'Juice' }, { tenantId: 't', userId: 'u' });
    expect(good).toMatchObject({ ok: true });
    expect(bodies[1]!.variables).toEqual({ id: 'P1', input: { name: 'Apple' } });
  });
});

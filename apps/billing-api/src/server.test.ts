import { createMockBilling, createRestBackend, BILLING_REST_OPS } from '@facet/adapters';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildBillingApi } from './server';

describe('billing API through the REST BackendAdapter', () => {
  const app = buildBillingApi({ billing: createMockBilling(), serviceKey: 'k' });
  const backend = createRestBackend({
    baseUrl: 'http://billing.local',
    serviceKey: 'k',
    ops: BILLING_REST_OPS,
    fetch: async (url, init) => {
      const u = new URL(String(url));
      const res = await app.inject({ method: init?.method as 'GET', url: u.pathname + u.search, headers: init?.headers as Record<string, string>, ...(init?.body === undefined ? {} : { payload: String(init.body) }) });
      return new Response(res.body === '' ? null : res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
    },
  });
  const ctx = { tenantId: 'northwind', userId: 'sam@northwind' };

  it('reads, refunds and enforces its own business rule', async () => {
    const list = (await backend.read('listInvoices', { customer: 'LUMEN-114' }, ctx)) as unknown[];
    expect(list).toHaveLength(2);
    expect(await backend.execute('createRefund', { id: 'inv_o_1002', amount: 20, reason: 'x' }, ctx)).toMatchObject({ ok: true, status: 201 });
    expect(await backend.execute('createRefund', { id: 'inv_o_1002', amount: 5000 }, ctx)).toMatchObject({ ok: false, status: 422 });
    expect(await backend.read('checkRefundVelocity', { id: 'inv_o_1002', amount: '5' }, ctx)).toEqual({ decision: 'allow' });
  });

  it('issues a credit, refuses one above its own ceiling, and needs a reason', async () => {
    expect(await backend.read('getCreditAccount', { id: 'LUMEN-114' }, ctx)).toEqual({ id: 'LUMEN-114', customer: 'LUMEN-114', balance: 300 });
    expect(await backend.execute('issueCredit', { id: 'LUMEN-114', amount: 25, reason: 'Outage' }, ctx)).toMatchObject({ ok: true, status: 201, body: { balance: 325, by: 'sam@northwind' } });
    expect(await backend.execute('issueCredit', { id: 'LUMEN-114', amount: 5000, reason: 'x' }, ctx)).toMatchObject({ ok: false, status: 422 });
    expect(await backend.execute('issueCredit', { id: 'LUMEN-114', amount: 5 }, ctx)).toMatchObject({ ok: false, status: 400 });
  });

  it('keeps tenants apart and refuses calls without the service key', async () => {
    await expect(backend.read('getInvoice', { id: 'inv_o_1001' }, { tenantId: 'globex', userId: 'kai@globex' })).rejects.toThrow();
    const res = await app.inject({ method: 'GET', url: '/invoices', headers: { 'x-tenant-id': 'northwind' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('openapi.yaml describes what the API really returns', () => {
  const spec = parse(readFileSync(fileURLToPath(new URL('../openapi.yaml', import.meta.url)), 'utf8')) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };
  const keys = (schema: string) => Object.keys(spec.components.schemas[schema]!.properties).sort();
  const app = buildBillingApi({ billing: createMockBilling(), serviceKey: 'k' });
  const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer k', 'x-tenant-id': 'northwind' } })).json() as Record<string, unknown>;

  it('for invoices, credits, refunds and credit grants', async () => {
    const list = (await get('/invoices?customer=LUMEN-114')) as unknown as Record<string, unknown>[];
    expect(Object.keys(list[0]!).sort()).toEqual(keys('Invoice'));
    expect(Object.keys(await get('/invoices/inv_o_1001')).sort()).toEqual(keys('Invoice'));
    expect(Object.keys(await get('/customers/LUMEN-114/credits')).sort()).toEqual(keys('Credits'));
    const refund = await app.inject({ method: 'POST', url: '/invoices/inv_o_1002/refunds', headers: { authorization: 'Bearer k', 'x-tenant-id': 'northwind' }, payload: { amount: 5 } });
    expect(Object.keys(refund.json() as object).sort()).toEqual(keys('Refund'));
    expect(Object.keys(await get('/credit-accounts/LUMEN-114')).sort()).toEqual(keys('Credits'));
    const grant = await app.inject({ method: 'POST', url: '/credit-accounts/LUMEN-114/grants', headers: { authorization: 'Bearer k', 'x-tenant-id': 'northwind' }, payload: { amount: 5, reason: 'Outage' } });
    expect(Object.keys(grant.json() as object).sort()).toEqual(keys('CreditGrant'));
  });
});

describe('Cordon signs each call instead of a standing key', () => {
  const setup = async () => {
    const { generateKeyPair, exportJWK, createLocalJWKSet } = await import('jose');
    const { cordonAssertionAuth, createCordonAssertionVerifier } = await import('@facet/adapters');
    const { privateKey, publicKey } = await generateKeyPair('Ed25519');
    const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'Ed25519' }] });
    const billing = createMockBilling();
    const app = buildBillingApi({ billing, cordon: createCordonAssertionVerifier({ keys: jwks, issuer: 'https://cordon.example', audience: 'billing' }) });
    const auth = cordonAssertionAuth({ key: { privateKey, kid: 'k1' }, issuer: 'https://cordon.example', audience: 'billing' });
    const backend = createRestBackend({
      baseUrl: 'http://billing.local', auth, ops: BILLING_REST_OPS,
      fetch: async (url, init) => {
        const u = new URL(String(url));
        const res = await app.inject({ method: init?.method as 'GET', url: u.pathname + u.search, headers: init?.headers as Record<string, string>, ...(init?.body === undefined ? {} : { payload: String(init.body) }) });
        return new Response(res.body === '' ? null : res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
      },
    });
    return { app, backend, auth };
  };

  it('accepts the signed token, takes the tenant from it, and runs a write once per Idempotency-Key', async () => {
    const { backend } = await setup();
    const ctx = { tenantId: 'northwind', userId: 'sam@northwind', requestId: 'cap-1', idempotencyKey: 'cordon-cap-1' };
    const first = await backend.execute('createRefund', { id: 'inv_o_1002', amount: 20 }, ctx);
    const again = await backend.execute('createRefund', { id: 'inv_o_1002', amount: 20 }, ctx);
    expect(first).toMatchObject({ ok: true, status: 201 });
    expect(again.body).toEqual(first.body);
    const inv = (await backend.read('getInvoice', { id: 'inv_o_1002' }, { tenantId: 'northwind', userId: 'sam@northwind' })) as { refundable: number };
    const fresh = (await createMockBilling().read('getInvoice', { id: 'inv_o_1002' }, { tenantId: 'northwind', userId: 'x' })) as { refundable: number };
    expect(inv.refundable).toBe(fresh.refundable - 20);
  });

  it('refuses no token, a static key, a token signed by another key, and a tenant header that disagrees with the token', async () => {
    const { app, auth } = await setup();
    expect((await app.inject({ method: 'GET', url: '/invoices', headers: { 'x-tenant-id': 'northwind' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/invoices', headers: { authorization: 'Bearer k', 'x-tenant-id': 'northwind' } })).statusCode).toBe(401);
    const { cordonAssertionAuth } = await import('@facet/adapters');
    const { generateKeyPair } = await import('jose');
    const other = cordonAssertionAuth({ key: { privateKey: (await generateKeyPair('Ed25519')).privateKey, kid: 'k1' }, issuer: 'https://cordon.example', audience: 'billing' });
    const forged = await other.headers({ tenantId: 'northwind', userId: 'sam@northwind' });
    expect((await app.inject({ method: 'GET', url: '/invoices', headers: { ...forged } })).statusCode).toBe(401);
    const good = await auth.headers({ tenantId: 'northwind', userId: 'sam@northwind' });
    expect((await app.inject({ method: 'GET', url: '/invoices', headers: { ...good, 'x-tenant-id': 'globex' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/invoices', headers: { ...good } })).statusCode).toBe(200);
  });
});

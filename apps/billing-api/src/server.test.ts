import { createMockBilling, createRestBackend, BILLING_REST_OPS } from '@facet/adapters';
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
  const ctx = { tenantId: 'orbitly', userId: 'sam@orbitly' };

  it('reads, refunds and enforces its own business rule', async () => {
    const list = (await backend.read('listInvoices', { customer: 'ACME-114' }, ctx)) as unknown[];
    expect(list).toHaveLength(2);
    expect(await backend.execute('createRefund', { id: 'inv_o_1002', amount: 20, reason: 'x' }, ctx)).toMatchObject({ ok: true, status: 201 });
    expect(await backend.execute('createRefund', { id: 'inv_o_1002', amount: 5000 }, ctx)).toMatchObject({ ok: false, status: 422 });
    expect(await backend.read('checkRefundVelocity', { id: 'inv_o_1002', amount: '5' }, ctx)).toEqual({ decision: 'allow' });
  });

  it('keeps tenants apart and refuses calls without the service key', async () => {
    await expect(backend.read('getInvoice', { id: 'inv_o_1001' }, { tenantId: 'kestrel', userId: 'kai@kestrel' })).rejects.toThrow();
    const res = await app.inject({ method: 'GET', url: '/invoices', headers: { 'x-tenant-id': 'orbitly' } });
    expect(res.statusCode).toBe(401);
  });
});

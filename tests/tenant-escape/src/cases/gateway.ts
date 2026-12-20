/**
 * Cross-tenant cases for the gateway. Acme Bank (A) holds a full session (every element, the
 * approver role) and tries to read or change Borealis Credit Union's (B) reads, approvals, audit
 * log and sessions. A tenant's identity comes only from its signed session, so every attempt must
 * fail with no byte of B's data in the response and B's state unchanged.
 */
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { TEST_IDS, TEST_OTHER_VENDOR_KEY, TEST_VENDOR_KEY } from '@facet/gateway/testing';
import type { TenantCredential, TenantEscapeCase } from '../registry';

const SERVICE = 'gateway';

async function call(app: FastifyInstance, method: 'GET' | 'POST', url: string, who: TenantCredential | Record<string, string>, payload?: unknown) {
  const headers = 'headers' in who ? (who.headers as Record<string, string>) : who;
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
  return { status: res.statusCode, body: res.body, json: <T>() => res.json<T>() };
}

/** B asks to isolate one of its own hosts; returns the pending approval id. */
async function bApproval(app: FastifyInstance, b: TenantCredential): Promise<string> {
  const res = await call(app, 'POST', '/v1/actions', b, { upstream: 'halvard', operationId: 'isolateHost', params: { id: 'hst_b1' }, body: { reason: 'b-private-reason-7f3a' } });
  expect(res.status).toBe(202);
  return res.json<{ approval: { id: string } }>().approval.id;
}

async function bApprovalStatus(app: FastifyInstance, b: TenantCredential, id: string): Promise<string> {
  return (await call(app, 'GET', `/v1/approvals/${id}`, b)).json<{ approval: { status: string } }>().approval.status;
}

// B's private data only. Ids that A itself typed (such as "hst_b1") may come back to A as A's own input.
const B_MARKERS = ['bcu-private-host', 'b-private-reason-7f3a', 'bcu-lead', TEST_IDS.borealis];
const expectNoLeak = (body: string, where: string) => expect(B_MARKERS.filter((m) => body.includes(m)), where).toEqual([]);

export const gatewayCases: TenantEscapeCase[] = [
  {
    service: SERVICE,
    route: 'POST /v1/sessions',
    description: 'a vendor mints a session only for its own tenants, never for another vendor’s',
    attempt: async (app) => {
      const res = await call(app, 'POST', '/v1/sessions', { authorization: `Bearer ${TEST_OTHER_VENDOR_KEY}` }, { tenantId: TEST_IDS.borealis, user: { id: 'x', role: 'soc-lead' }, elements: ['halvard.hosts'] });
      expect(res.status).toBe(404);
      expect(res.body).not.toContain('token');
      const own = await call(app, 'POST', '/v1/sessions', { authorization: `Bearer ${TEST_VENDOR_KEY}` }, { tenantId: TEST_IDS.orion, user: { id: 'x', role: 'soc-lead' }, elements: ['halvard.hosts'] });
      expect(own.status).toBe(404);
    },
  },
  {
    service: SERVICE,
    route: 'POST /v1/sessions/revoke',
    description: 'a vendor cannot revoke another vendor’s sessions',
    attempt: async (app, { b }) => {
      const token = (b.headers.authorization ?? '').replace('Bearer ', '');
      const res = await call(app, 'POST', '/v1/sessions/revoke', { authorization: `Bearer ${TEST_OTHER_VENDOR_KEY}` }, { token });
      expect(res.status).toBe(404);
      expect((await call(app, 'GET', '/v1/session', b)).status).toBe(200);
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/session',
    description: 'A’s session describes A only',
    attempt: async (app, { a }) => {
      const res = await call(app, 'GET', '/v1/session', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'session');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/upstreams/:upstream/*',
    description: 'A reads with A’s credential: B’s hosts never appear, not even by id',
    attempt: async (app, { a }) => {
      const list = await call(app, 'GET', '/v1/upstreams/halvard/hosts', a);
      expect(list.status).toBe(200);
      expectNoLeak(list.body, 'host list');
      const byId = await call(app, 'GET', '/v1/upstreams/halvard/hosts/hst_b1', a);
      expect(byId.status).toBe(404);
      expectNoLeak(byId.body, 'host by id');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/elements/:element',
    description: 'A’s render decision comes from A’s own tenant record, and its audit entry stays in A’s log',
    attempt: async (app, { a, b }) => {
      const res = await call(app, 'GET', '/v1/elements/halvard.hosts', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'render decision');
      const bLog = await call(app, 'GET', '/v1/audit?limit=500', b);
      expect(bLog.json<{ entries: { action: string; actor: { id: string } }[] }>().entries.filter((e) => e.action === 'render' && e.actor.id !== 'bcu-lead')).toEqual([]);
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/elements/:element/mapping',
    description: 'a published mapping is schema only and the same for every tenant: no tenant data rides along',
    attempt: async (app, { a, b }) => {
      const ra = await call(app, 'GET', '/v1/elements/halvard.hosts/mapping', a);
      const rb = await call(app, 'GET', '/v1/elements/halvard.hosts/mapping', b);
      expect(ra.status).toBe(200);
      expectNoLeak(ra.body, 'mapping');
      expect(ra.body).toBe(rb.body);
      const pinned = await call(app, 'GET', '/v1/upstreams/halvard/hosts', { ...a.headers, 'facet-element-version': '1.0.0' });
      expect(pinned.status).toBe(200);
      expectNoLeak(pinned.body, 'pinned host list');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/export/:upstream/*',
    description: 'A’s export holds A’s rows only, fetched with A’s credential',
    attempt: async (app, { a }) => {
      const res = await call(app, 'GET', '/v1/export/halvard/hosts', a);
      expect([200, 403]).toContain(res.status);
      expectNoLeak(res.body, 'export');
      const byId = await call(app, 'GET', '/v1/export/halvard/hosts/hst_b1', a);
      expect(byId.status).toBe(404);
      expectNoLeak(byId.body, 'export by id');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/actions',
    description: 'action states describe A’s own session only',
    attempt: async (app, { a }) => {
      const res = await call(app, 'GET', '/v1/actions', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'action states');
    },
  },
  {
    service: SERVICE,
    route: 'POST /v1/actions',
    description: 'A’s action on B’s host id runs with A’s credential and cannot touch B',
    attempt: async (app, { a, b }) => {
      const res = await call(app, 'POST', '/v1/actions', a, { upstream: 'halvard', operationId: 'resolveAlert', params: { id: 'hst_b1' }, body: { resolution_note: 'x' } });
      expectNoLeak(res.body, 'action');
      const hosts = await call(app, 'GET', '/v1/upstreams/halvard/hosts', b);
      expect(hosts.body).toContain('"status":"online"');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/approvals',
    description: 'A’s approval inbox never lists B’s requests',
    attempt: async (app, { a, b }) => {
      await bApproval(app, b);
      const res = await call(app, 'GET', '/v1/approvals', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'approvals list');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/approvals/:id',
    description: 'A cannot read B’s approval by id',
    attempt: async (app, { a, b }) => {
      const id = await bApproval(app, b);
      const res = await call(app, 'GET', `/v1/approvals/${id}`, a);
      expect(res.status).toBe(404);
      expectNoLeak(res.body, 'approval by id');
    },
  },
  {
    service: SERVICE,
    route: 'POST /v1/approvals/:id/approve',
    description: 'A (an approver) cannot approve B’s request, and nothing runs',
    attempt: async (app, { a, b }) => {
      const id = await bApproval(app, b);
      const res = await call(app, 'POST', `/v1/approvals/${id}/approve`, a, {});
      expect(res.status).toBe(404);
      expectNoLeak(res.body, 'approve');
      expect(await bApprovalStatus(app, b, id)).toBe('pending');
    },
  },
  {
    service: SERVICE,
    route: 'POST /v1/approvals/:id/reject',
    description: 'A cannot reject B’s request',
    attempt: async (app, { a, b }) => {
      const id = await bApproval(app, b);
      const res = await call(app, 'POST', `/v1/approvals/${id}/reject`, a, {});
      expect(res.status).toBe(404);
      expect(await bApprovalStatus(app, b, id)).toBe('pending');
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/audit',
    description: 'A’s audit log holds only A’s entries',
    attempt: async (app, { a, b }) => {
      await bApproval(app, b);
      const res = await call(app, 'GET', '/v1/audit?limit=500', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'audit');
      const entries = res.json<{ entries: { tenantId: string }[] }>().entries;
      expect(entries.every((e) => e.tenantId === TEST_IDS.acme)).toBe(true);
    },
  },
  {
    service: SERVICE,
    route: 'GET /v1/audit/verify',
    description: 'verifying A’s chain says nothing about B’s',
    attempt: async (app, { a, b }) => {
      await bApproval(app, b);
      const res = await call(app, 'GET', '/v1/audit/verify', a);
      expect(res.status).toBe(200);
      expectNoLeak(res.body, 'verify');
    },
  },
];

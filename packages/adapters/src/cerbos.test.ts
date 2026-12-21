// The Cerbos adapter against a stand-in PDP (the same /api/check/resources API, answering from a
// policy table that the test changes): kind and action from the permission, tenant scope, fail closed.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cerbosTarget, createCerbosPolicy, type Principal } from './index';

// kind -> action -> roles allowed
let policy: Record<string, Record<string, string[]>> = { invoices: { read: ['viewer', 'support'] }, refunds: { create: ['support'] } };
let mode: 'ok' | 'down' | 'garbage' = 'ok';
let pdp: Server;
let url: string;
const bodies: Array<{ principal: { id: string; roles: string[]; scope?: string; attr: Record<string, unknown> }; resources: Array<{ actions: string[]; resource: { kind: string; id: string; scope?: string } }> }> = [];

beforeAll(async () => {
  pdp = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      if (mode === 'down' || req.url !== '/api/check/resources') {
        res.statusCode = 503;
        res.end('{}');
        return;
      }
      const body = JSON.parse(raw) as (typeof bodies)[number];
      bodies.push(body);
      res.setHeader('content-type', 'application/json');
      if (mode === 'garbage') {
        res.end('{"results":[{"actions":{"read":"MAYBE"}}]}');
        return;
      }
      const r = body.resources[0]!;
      const actions = Object.fromEntries(r.actions.map((a) => [a, (policy[r.resource.kind]?.[a] ?? []).some((role) => body.principal.roles.includes(role)) ? 'EFFECT_ALLOW' : 'EFFECT_DENY']));
      res.end(JSON.stringify({ requestId: 'x', results: [{ resource: { id: r.resource.id, kind: r.resource.kind }, actions }] }));
    });
  });
  await new Promise<void>((r) => pdp.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${String((pdp.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => pdp.close(() => r())));

const sam: Principal = { tenantId: 'northwind', userId: 'sam@northwind', roles: ['support'], attributes: { region: 'eu' } };

describe('Cerbos policy', () => {
  it('maps a permission to kind and action, and refuses names Cerbos would not accept', () => {
    expect(cerbosTarget('invoices:read')).toEqual({ kind: 'invoices', action: 'read' });
    expect(cerbosTarget('approve')).toEqual({ kind: 'cordon', action: 'approve' });
    expect(cerbosTarget('in voices:read')).toBeUndefined();
    expect(cerbosTarget('invoices:')).toBeUndefined();
  });

  it('asks Cerbos per permission, with the tenant as scope, and follows a policy change on the next call', async () => {
    mode = 'ok';
    const cerbos = createCerbosPolicy({ url, tenantScope: true });
    expect(await cerbos.roles(sam)).toBeUndefined();
    expect(await cerbos.check(sam, 'refunds:create')).toEqual({ allow: true });
    const sent = bodies.at(-1)!;
    expect(sent.principal).toMatchObject({ id: 'sam@northwind', roles: ['support'], scope: 'northwind', attr: { region: 'eu', tenant: 'northwind' } });
    expect(sent.resources[0]).toMatchObject({ actions: ['create'], resource: { kind: 'refunds', id: '_', scope: 'northwind' } });
    policy = { ...policy, refunds: { create: ['finance_manager'] } };
    expect(await cerbos.check(sam, 'refunds:create')).toEqual({ allow: false, reason: "Your organisation's policy does not grant refunds:create." });
    expect(await cerbos.check(sam, 'invoices:read', { type: 'invoice', id: 'NW-1001' })).toMatchObject({ allow: false });
    expect(bodies.at(-1)!.resources[0]!.resource).toMatchObject({ kind: 'invoice', id: 'NW-1001' });
  });

  it('denies when the PDP is down or answers anything but EFFECT_ALLOW', async () => {
    const cerbos = createCerbosPolicy({ url });
    mode = 'down';
    expect(await cerbos.check(sam, 'invoices:read')).toEqual({ allow: false, reason: 'The policy engine is not answering, so this is denied.' });
    mode = 'garbage';
    expect(await cerbos.check(sam, 'invoices:read')).toMatchObject({ allow: false });
    mode = 'ok';
    expect(await cerbos.check(sam, 'invoices:read')).toEqual({ allow: true });
  });
});

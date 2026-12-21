// The Permit adapter against a stand-in PDP (POST /allowed with a bearer key): what is asked, tenant
// per call, a policy change on the next call, and fail closed.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPermitPolicy, type Principal } from './index';

let grants: Record<string, string[]> = { 'sam@northwind': ['invoices:read', 'refunds:create'] };
let mode: 'ok' | 'down' = 'ok';
let pdp: Server;
let url: string;
const seen: Array<{ auth?: string; body: { user: { key: string }; action: string; resource: { type: string; key?: string; tenant: string } } }> = [];

beforeAll(async () => {
  pdp = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      if (mode === 'down' || req.url !== '/allowed' || req.headers.authorization !== 'Bearer permit_key_test') {
        res.statusCode = mode === 'down' ? 503 : 401;
        res.end('{}');
        return;
      }
      const body = JSON.parse(raw) as (typeof seen)[number]['body'];
      seen.push({ body, ...(req.headers.authorization === undefined ? {} : { auth: req.headers.authorization }) });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ allow: (grants[body.user.key] ?? []).includes(`${body.resource.type}:${body.action}`) }));
    });
  });
  await new Promise<void>((r) => pdp.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${String((pdp.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => pdp.close(() => r())));

const sam: Principal = { tenantId: 'northwind', userId: 'sam@northwind', roles: ['support'], attributes: {} };

describe('Permit policy', () => {
  it('asks the PDP per permission in the user\'s tenant, and follows a change on the next call', async () => {
    mode = 'ok';
    const permit = createPermitPolicy({ url, apiKey: 'permit_key_test' });
    expect(await permit.roles(sam)).toBeUndefined();
    expect(await permit.check(sam, 'refunds:create')).toEqual({ allow: true });
    expect(seen.at(-1)!.body).toMatchObject({ user: { key: 'sam@northwind' }, action: 'create', resource: { type: 'refunds', tenant: 'northwind' } });
    grants = { 'sam@northwind': ['invoices:read'] };
    expect(await permit.check(sam, 'refunds:create')).toMatchObject({ allow: false });
    expect(await permit.check(sam, 'invoices:read', { type: 'invoices', id: 'NW-1001' })).toEqual({ allow: true });
    expect(seen.at(-1)!.body.resource).toMatchObject({ key: 'NW-1001' });
  });

  it('denies with a wrong key, when the PDP is down, and refuses to start without a key', async () => {
    expect(await createPermitPolicy({ url, apiKey: 'wrong' }).check(sam, 'invoices:read')).toMatchObject({ allow: false, reason: 'The policy engine is not answering, so this is denied.' });
    mode = 'down';
    expect(await createPermitPolicy({ url, apiKey: 'permit_key_test' }).check(sam, 'invoices:read')).toMatchObject({ allow: false });
    mode = 'ok';
    expect(() => createPermitPolicy({ url, apiKey: ' ' })).toThrow('API key');
  });
});

// The OPA adapter against a stand-in OPA (the same REST data API, answering from a role table that the
// test changes), and the composition with the OIDC adapter.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpaPolicy, withPolicy, type AuthAdapter, type Principal } from './index';

const grants: Record<string, string[]> = { viewer: ['invoices:read'], support: ['invoices:read', 'refunds:create'] };
let assignments: Record<string, string[]> = { 'sam@northwind': ['support'] };
let up = true;
let opa: Server;
let url: string;
const seen: { path: string; auth?: string }[] = [];

beforeAll(async () => {
  opa = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', ...(req.headers.authorization === undefined ? {} : { auth: req.headers.authorization }) });
      if (!up) {
        res.statusCode = 500;
        res.end('{}');
        return;
      }
      const { input } = JSON.parse(body) as { input: { user: { id: string }; permission?: string } };
      const roles = assignments[input.user.id];
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/data/cordon/roles') res.end(JSON.stringify(roles === undefined ? {} : { result: roles }));
      else res.end(JSON.stringify({ result: (roles ?? []).some((r) => grants[r]?.includes(input.permission ?? '') === true) }));
    });
  });
  await new Promise<void>((r) => opa.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${String((opa.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => opa.close(() => r())));

/** An IdP that says who the user is and puts a stale role in the token. */
const idp: AuthAdapter = {
  verify: async (token) => ({ tenantId: 'northwind', userId: token, roles: ['support'], attributes: {} }) satisfies Principal,
  check: async () => ({ allow: true }),
};

describe('OPA policy engine', () => {
  it('takes roles and decisions from OPA on every call, so a role change applies to the next one', async () => {
    const auth = withPolicy(idp, createOpaPolicy({ url, token: 'opa-token' }));
    const p = await auth.verify('sam@northwind');
    expect(p.roles).toEqual(['support']);
    expect(await auth.check(p, 'refunds:create')).toEqual({ allow: true });

    assignments = { 'sam@northwind': ['viewer'] };
    const later = await auth.verify('sam@northwind');
    expect(later.roles).toEqual(['viewer']);
    expect((await auth.check(later, 'refunds:create')).allow).toBe(false);
    expect(seen.at(-1)).toEqual({ path: '/v1/data/cordon/allow', auth: 'Bearer opa-token' });
  });

  it('keeps the token roles when the policy has no opinion on them', async () => {
    const auth = withPolicy(idp, createOpaPolicy({ url }));
    expect((await auth.verify('new@northwind')).roles).toEqual(['support']);
  });

  it('fails closed when OPA is down', async () => {
    up = false;
    try {
      const auth = withPolicy(idp, createOpaPolicy({ url }));
      const p = await auth.verify('sam@northwind');
      expect(p.roles).toEqual([]);
      expect(await auth.check(p, 'invoices:read')).toEqual({ allow: false, reason: 'The policy engine is not answering, so this is denied.' });
    } finally {
      up = true;
    }
  });

  it('refuses a package name that is not a Rego path', () => {
    expect(() => createOpaPolicy({ url, package: '../admin' })).toThrow(/Rego package/);
  });
});

// The OIDC adapter against a real (local) IdP: discovery and JWKS over HTTP, keys that rotate, and the
// tokens an attacker would try.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthError, createOidcAuth, discoverJwksUri, type AuthAdapter } from './index';

interface Key { kid: string; privateKey: CryptoKey; jwk: JWK }
const newKey = async (kid: string): Promise<Key> => {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' } };
};

let server: Server;
let issuer: string;
let published: Key[] = [];
let discoveryIssuer: (iss: string) => string = (iss) => iss;
const AUD = 'https://api.acme.example/cordon';

beforeAll(async () => {
  published = [await newKey('k1')];
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/.well-known/openid-configuration') res.end(JSON.stringify({ issuer: discoveryIssuer(issuer), jwks_uri: `${issuer}/keys` }));
    else if (req.url === '/keys') res.end(JSON.stringify({ keys: published.map((k) => k.jwk) }));
    else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const sign = (key: Key, claims: Record<string, unknown>, o: { iss?: string; aud?: string; exp?: number; alg?: string } = {}) =>
  new SignJWT(claims).setProtectedHeader({ alg: o.alg ?? 'RS256', kid: key.kid }).setIssuer(o.iss ?? issuer).setAudience(o.aud ?? AUD)
    .setSubject('user-42').setIssuedAt().setExpirationTime(o.exp ?? Math.floor(Date.now() / 1000) + 300).sign(key.privateKey);

const auth = (extra: Partial<Parameters<typeof createOidcAuth>[0]> = {}): Promise<AuthAdapter> => createOidcAuth({
  issuer, audience: AUD, allowInsecure: true, keyRefetchCooldownMs: 0,
  claims: { tenant: 'https://acme.example/org', roles: 'https://acme.example/roles', attributes: ['department'] },
  permissions: { support: ['invoices:read', 'refunds:create'], viewer: ['invoices:read'] },
  ...extra,
});

describe('OIDC AuthAdapter', () => {
  it('verifies a token through discovery and JWKS, and reads tenant, roles and attributes from namespaced claims', async () => {
    const a = await auth();
    const p = await a.verify(await sign(published[0]!, { 'https://acme.example/org': 'northwind', 'https://acme.example/roles': ['support'], department: 'billing' }));
    expect(p).toEqual({ tenantId: 'northwind', userId: 'user-42', roles: ['support'], attributes: { department: 'billing' } });
    expect(await a.check(p, 'refunds:create')).toEqual({ allow: true });
    expect((await a.check(p, 'credits:read')).allow).toBe(false);
  });

  it('follows a dotted path for nested claims (Keycloak realm_access.roles)', async () => {
    const a = await auth({ claims: { tenant: 'org', roles: 'realm_access.roles' } });
    const p = await a.verify(await sign(published[0]!, { org: 'globex', realm_access: { roles: ['viewer'] } }));
    expect(p).toMatchObject({ tenantId: 'globex', roles: ['viewer'] });
  });

  it('puts everyone in one organisation for an internal deployment', async () => {
    const a = await auth({ fixedTenant: 'acme' });
    expect((await a.verify(await sign(published[0]!, { 'https://acme.example/roles': ['viewer'] }))).tenantId).toBe('acme');
  });

  it('can grant permissions from OAuth scopes', async () => {
    const a = await auth({ scopesArePermissions: true });
    const p = await a.verify(await sign(published[0]!, { 'https://acme.example/org': 'northwind', scope: 'openid credits:read' }));
    expect(await a.check(p, 'credits:read')).toEqual({ allow: true });
  });

  it('refuses the tokens an attacker would try', async () => {
    const a = await auth();
    const claims = { 'https://acme.example/org': 'northwind', 'https://acme.example/roles': ['support'] };
    const bad = [
      await sign(published[0]!, claims, { iss: 'https://evil.example' }),
      await sign(published[0]!, claims, { aud: 'https://another-api.example' }),
      await sign(published[0]!, claims, { exp: Math.floor(Date.now() / 1000) - 120 }),
      await sign(await newKey('k1'), claims), // right key id, wrong key
      await sign(published[0]!, {}), // no tenant claim
      `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify({ ...claims, iss: issuer, aud: AUD, sub: 'x', exp: 9_999_999_999 })).toString('base64url')}.`,
      await new SignJWT(claims).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setIssuer(issuer).setAudience(AUD).setSubject('x').setExpirationTime('5m').sign(new TextEncoder().encode('a-shared-secret-of-sufficient-length!')),
    ];
    for (const t of bad) await expect(a.verify(t)).rejects.toBeInstanceOf(AuthError);
    await expect(a.verify(bad[2]!)).rejects.toThrow('token expired');
  });

  it('picks up a rotated key without a restart', async () => {
    const a = await auth();
    const claims = { 'https://acme.example/org': 'northwind' };
    await a.verify(await sign(published[0]!, claims));
    const k2 = await newKey('k2');
    published = [...published, k2];
    expect((await a.verify(await sign(k2, claims))).tenantId).toBe('northwind');
  });

  it('checks the discovery document is the issuer’s own, and wants https', async () => {
    discoveryIssuer = () => 'https://evil.example';
    await expect(discoverJwksUri(issuer, { allowInsecure: true })).rejects.toThrow(/names another issuer/);
    discoveryIssuer = (iss) => iss;
    await expect(discoverJwksUri(issuer)).rejects.toThrow(/https/);
  });
});

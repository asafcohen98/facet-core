// The proxy in production mode: tokens from a real OIDC IdP (served locally over HTTP), no demo routes.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from 'jose';
import { DEMO_FLAGS, DEMO_PERMISSIONS, createMockBilling, createMockFlags, createOidcAuth } from '@facet/adapters';
import type { UiView } from '@facet/contract';
import { createAdminReads, createEngine, createMemoryStore, generatePem, loadSigningKeys } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capabilitiesFromEnv, oidcOptionsFromEnv, parsePermissions, policyFromEnv, storeKindFromEnv } from './config';
import { buildProxy } from './index';

const manifest = loadManifest(readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8'));
const AUD = 'cordon';
let idp: Server;
let issuer: string;
let key: { privateKey: CryptoKey; jwk: JWK };
let app: Awaited<ReturnType<typeof buildProxy>>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  key = { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: 'idp-1', alg: 'ES256' } };
  idp = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(req.url === '/keys' ? JSON.stringify({ keys: [key.jwk] }) : JSON.stringify({ issuer, jwks_uri: `${issuer}/keys` }));
  });
  await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${String((idp.address() as AddressInfo).port)}`;
  const { privatePem, publicPem } = generatePem();
  const auth = await createOidcAuth({ issuer, audience: AUD, allowInsecure: true, claims: { tenant: 'org_id', roles: 'groups' }, permissions: DEMO_PERMISSIONS });
  const store = createMemoryStore();
  const engine = createEngine({
    manifest,
    auth,
    flags: createMockFlags(DEMO_FLAGS),
    backend: createMockBilling(),
    keys: await loadSigningKeys(privatePem, publicPem),
    store,
  });
  app = await buildProxy({ engine, adminReads: createAdminReads({ auth, store }) });
});
afterAll(() => new Promise<void>((r) => idp.close(() => r())));

const tokenFor = (sub: string, org: string, groups: string[], iss = issuer) =>
  new SignJWT({ org_id: org, groups }).setProtectedHeader({ alg: 'ES256', kid: 'idp-1' }).setIssuer(iss).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(key.privateKey);
const render = (token: string) => app.inject({ method: 'POST', url: '/v1/render', headers: { authorization: `Bearer ${token}` }, payload: { widget: 'invoices', params: { customer: 'LUMEN-114' } } });

describe('proxy with the company’s OIDC IdP', () => {
  it('renders per the roles in the IdP token, and runs an action on its capability', async () => {
    const support = await tokenFor('00u-support', 'northwind', ['support']);
    const view = (await render(support)).json() as { payload: UiView };
    expect(view.payload.rows[0]!.values.contact_email).toBe('dana@lumen.example');
    const cap = view.payload.rows.find((r) => r.values.number === 'NW-1002')!.actions[0]!.capability;
    const act = await app.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${support}` }, payload: { capability: cap, input: { amount: 20 } } });
    expect(act.json()).toMatchObject({ outcome: 'executed' });

    const viewer = (await render(await tokenFor('00u-viewer', 'northwind', ['viewer']))).json() as { payload: UiView };
    expect(viewer.payload.rows[0]!.values.contact_email).toBe('••••••');
  });

  it('refuses a token from another issuer, and has no demo routes', async () => {
    expect((await render(await tokenFor('00u-x', 'northwind', ['support'], 'https://evil.example'))).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/demo/token', payload: { userId: 'sam@northwind' } })).statusCode).toBe(404);
  });
});

describe('admin console with the company’s IdP', () => {
  it('lets a finance manager read their own tenant’s log with their IdP token, and nothing more', async () => {
    await render(await tokenFor('00u-support', 'northwind', ['support']));
    const fm = await tokenFor('00u-finance', 'northwind', ['finance_manager']);
    const get = (t: string, url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${t}` } });
    expect((await get(fm, '/v1/admin/me')).json()).toMatchObject({ userId: '00u-finance', tenantId: 'northwind', can: { readAudit: true, readAllTenants: false } });
    const page = (await get(fm, '/v1/admin/audit')).json() as { entries: { actor: { userId: string } }[]; verify: { ok: boolean } };
    expect(page.verify.ok).toBe(true);
    expect(page.entries.some((e) => e.actor.userId === '00u-support')).toBe(true);
    expect((await get(fm, '/v1/admin/audit?tenant=globex')).statusCode).toBe(403);
    expect((await get(await tokenFor('00u-support', 'northwind', ['support']), '/v1/admin/audit')).statusCode).toBe(403);
    expect((await get(await tokenFor('00u-finance', 'northwind', ['finance_manager'], 'https://evil.example'), '/v1/admin/me')).statusCode).toBe(401);
  });
});

describe('configuration from the environment', () => {
  it('reads the OIDC settings and the role → permission file', () => {
    const o = oidcOptionsFromEnv({
      FACET_OIDC_ISSUER: 'https://acme.okta.com/oauth2/default', FACET_OIDC_AUDIENCE: 'api://cordon', FACET_OIDC_PERMISSIONS: '/etc/cordon/permissions.json',
      FACET_OIDC_TENANT_CLAIM: 'org_id', FACET_OIDC_ROLES_CLAIM: 'groups', FACET_OIDC_ATTRIBUTES: 'department, region',
    }, () => '{"support":["invoices:read"]}');
    expect(o).toMatchObject({ issuer: 'https://acme.okta.com/oauth2/default', audience: 'api://cordon', permissions: { support: ['invoices:read'] }, claims: { tenant: 'org_id', roles: 'groups', attributes: ['department', 'region'] }, allowInsecure: false });
  });

  it('names what is missing or malformed', () => {
    expect(() => oidcOptionsFromEnv({ FACET_OIDC_AUDIENCE: 'x', FACET_OIDC_PERMISSIONS: 'p' }, () => '{}')).toThrow('FACET_OIDC_ISSUER is required');
    expect(() => parsePermissions('{"support":"invoices:read"}')).toThrow('permissions.support');
    expect(storeKindFromEnv({})).toBe('memory');
    expect(() => storeKindFromEnv({ FACET_STORE: 'postgres' })).toThrow('DATABASE_URL is required');
    expect(policyFromEnv({})).toBeUndefined();
    expect(oidcOptionsFromEnv({ FACET_OIDC_ISSUER: 'https://idp', FACET_OIDC_AUDIENCE: 'a', FACET_POLICY: 'opa' }).permissions).toEqual({});
    expect(() => policyFromEnv({ FACET_POLICY: 'opa' })).toThrow('FACET_OPA_URL is required');
    expect(policyFromEnv({ FACET_POLICY: 'opa', FACET_OPA_URL: 'http://opa:8181' })).toBeDefined();
    expect(() => policyFromEnv({ FACET_POLICY: 'cerbos' })).toThrow('FACET_CERBOS_URL is required');
    expect(policyFromEnv({ FACET_POLICY: 'cerbos', FACET_CERBOS_URL: 'http://cerbos:3592', FACET_CERBOS_TENANT_SCOPE: '1' })).toBeDefined();
    expect(() => policyFromEnv({ FACET_POLICY: 'permit' })).toThrow('FACET_PERMIT_API_KEY are required');
    expect(policyFromEnv({ FACET_POLICY: 'permit', FACET_PERMIT_PDP_URL: 'http://pdp:7766', FACET_PERMIT_API_KEY: 'k' })).toBeDefined();
    expect(() => policyFromEnv({ FACET_POLICY: 'casbin' })).toThrow('none, opa, cerbos or permit');
    expect(capabilitiesFromEnv({})).toBe('store');
    expect(() => capabilitiesFromEnv({ FACET_CAPABILITIES: 'redis' })).toThrow('REDIS_URL is required');
    expect(capabilitiesFromEnv({ FACET_CAPABILITIES: 'redis', REDIS_URL: 'redis://redis:6379' })).toEqual({ redisUrl: 'redis://redis:6379' });
  });
});

describe('provider selection (CORDON_*_PROVIDER)', async () => {
  const { allDemo, providerKindsFromEnv, providersFromEnv } = await import('./providers');
  it('defaults every seam to demo, and refuses unknown names and missing settings', async () => {
    expect(allDemo(providerKindsFromEnv({}))).toBe(true);
    expect(providerKindsFromEnv({ CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_POLICY_PROVIDER: 'webhook', CORDON_FLAG_PROVIDER: 'http' })).toEqual({ identity: 'oidc', policy: 'webhook', flags: 'http' });
    expect(() => providerKindsFromEnv({ CORDON_POLICY_PROVIDER: 'casbin' })).toThrow('CORDON_POLICY_PROVIDER must be one of demo, webhook, opa');
    await expect(providersFromEnv({ CORDON_IDENTITY_PROVIDER: 'oidc' })).rejects.toThrow('CORDON_OIDC_JWKS_URL is required');
    await expect(providersFromEnv({ CORDON_POLICY_PROVIDER: 'webhook' })).rejects.toThrow('CORDON_POLICY_WEBHOOK_URL is required');
    await expect(providersFromEnv({ CORDON_FLAG_PROVIDER: 'http' })).rejects.toThrow('CORDON_FLAGS_HTTP_URL is required');
    await expect(providersFromEnv({ CORDON_FLAG_PROVIDER: 'openfeature' })).rejects.toThrow('needs an OpenFeature provider');
    const built = await providersFromEnv({ CORDON_POLICY_PROVIDER: 'opa', CORDON_OPA_URL: 'http://opa:8181', CORDON_RENDER_CACHE_TTL_MS: '0' });
    expect(built.kinds).toEqual({ identity: 'demo', policy: 'opa', flags: 'demo' });
  });
});

describe('backend from configuration (CORDON_BACKEND_*)', async () => {
  const { backendFromEnv } = await import('./config');
  const files: Record<string, string> = {
    'ops.yaml': 'ops:\n  listInvoices: { method: GET, path: /invoices, query: [customer] }\n',
    'openapi.yaml': readFileSync(fileURLToPath(new URL('../../../apps/billing-api/openapi.yaml', import.meta.url)), 'utf8'),
  };
  const read = (p: string) => files[p] ?? '';
  it('reads operations from OpenAPI or YAML, and refuses to start when the manifest calls one that is missing', () => {
    expect(Object.keys(backendFromEnv({ CORDON_BACKEND_OPENAPI: 'openapi.yaml' }, ['listInvoices', 'issueCredit'], read).ops)).toContain('issueCredit');
    expect(() => backendFromEnv({ CORDON_BACKEND_OPS: 'ops.yaml' }, ['listInvoices', 'createRefund'], read)).toThrow('not configured: createRefund');
    expect(backendFromEnv({ CORDON_BACKEND_OPS: 'ops.yaml', CORDON_BACKEND_TENANT_HEADER: 'x-org' }, ['listInvoices'], read)).toMatchObject({ tenantHeader: 'x-org' });
  });
  it('chooses the backend auth, and needs the client-credentials settings', () => {
    expect(() => backendFromEnv({ CORDON_BACKEND_AUTH: 'client-credentials' }, [], read)).toThrow('CORDON_BACKEND_TOKEN_URL');
    expect(() => backendFromEnv({ CORDON_BACKEND_AUTH: 'magic' }, [], read)).toThrow('service-key, client-credentials or none');
    expect(backendFromEnv({ CORDON_BACKEND_AUTH: 'client-credentials', CORDON_BACKEND_TOKEN_URL: 'https://idp.example/token', CORDON_BACKEND_CLIENT_ID: 'c', CORDON_BACKEND_CLIENT_SECRET: 's' }, [], read).auth).toBeDefined();
  });
});

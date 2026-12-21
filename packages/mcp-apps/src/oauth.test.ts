// Per-employee sign-in for MCP clients, end to end over real HTTP: an MCP client with the SDK's OAuth
// support finds Cordon's authorization server from the MCP server, registers itself, the person sees
// Cordon's consent screen and signs in at the company IdP (the test IdP), and the client then uses the
// widgets as that person. The proxy only ever sees a token issued for it, never the MCP client's token.
import { readFileSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport, auth, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { createMockBilling } from '@facet/adapters';
import { createAdminReads, createEngine, createMemoryStore, generatePem, loadSigningKeys } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import { buildBroker, newBrokerKey } from '@facet/oauth-broker';
import { buildProxy, providersFromEnv } from '@facet/proxy';
import { createTestIdp } from '@facet-app/test-idp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PayloadCache, httpProxyClient } from './mcp';
import { createMcpOAuth } from './oauth';
import { buildServer } from './server';

const manifestText = readFileSync(fileURLToPath(new URL('../../../config/manifest.billing.yaml', import.meta.url)), 'utf8');
const SECRET = 'exchange-secret-for-tests-only-0123456789';
const UPSTREAM_SECRET = 'upstream-secret-for-tests';
const freePort = () => new Promise<number>((r) => { const s = netServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });

let idp: Server;
let broker: FastifyInstance;
let proxy: FastifyInstance;
let mcp: FastifyInstance;
let IDP = '';
let BROKER = '';
let PROXY = '';
let MCP = '';
const store = createMemoryStore();

beforeAll(async () => {
  const [ip, bp, pp, mp] = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  IDP = `http://127.0.0.1:${String(ip)}`;
  BROKER = `http://127.0.0.1:${String(bp)}`;
  PROXY = `http://127.0.0.1:${String(pp)}`;
  MCP = `http://127.0.0.1:${String(mp)}`;
  idp = await createTestIdp({ issuer: IDP, clients: [{ clientId: 'cordon-broker', secret: UPSTREAM_SECRET, redirects: [`${BROKER}/callback`] }] });
  await new Promise<void>((r) => idp.listen(ip, '127.0.0.1', r));

  broker = await buildBroker({
    issuer: BROKER, resources: [`${MCP}/mcp`], key: await newBrokerKey(),
    upstream: { issuer: IDP, clientId: 'cordon-broker', clientSecret: UPSTREAM_SECRET },
    exchange: [{ clientId: 'cordon-mcp', clientSecret: SECRET, audience: 'cordon' }],
  });
  await broker.listen({ port: bp, host: '127.0.0.1' });

  // The proxy trusts the company IdP (the admin console, the company's own app) and Cordon's broker.
  const { auth: proxyAuth, flags } = await providersFromEnv({
    CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_OIDC_ISSUER: IDP, CORDON_OIDC_JWKS_URL: `${IDP}/jwks`, CORDON_OIDC_AUDIENCE: 'cordon',
    CORDON_BROKER_ISSUER: BROKER,
  });
  const { privatePem, publicPem } = generatePem();
  const engine = createEngine({ manifest: loadManifest(manifestText), manifestText, auth: proxyAuth, flags, backend: createMockBilling(), keys: await loadSigningKeys(privatePem, publicPem), store });
  proxy = await buildProxy({ engine, adminReads: createAdminReads({ auth: proxyAuth, store }), rateLimit: false });
  await proxy.listen({ port: pp, host: '127.0.0.1' });

  mcp = buildServer({}, {
    deps: { manifest: loadManifest(manifestText), proxy: httpProxyClient(PROXY), cache: new PayloadCache(), appHtml: (w) => `<html>${w}</html>` },
    allowedOrigins: [],
    oauth: createMcpOAuth({ resource: `${MCP}/mcp`, issuer: BROKER, clientId: 'cordon-mcp', clientSecret: SECRET, proxyAudience: 'cordon' }),
  });
  await mcp.listen({ port: mp, host: '127.0.0.1' });
});
afterAll(async () => {
  await Promise.all([mcp.close(), proxy.close(), broker.close(), new Promise<void>((r) => idp.close(() => r()))]);
});

/** An MCP client's OAuth state, kept in memory. */
function memoryProvider(redirect: string, method: 'none' | 'client_secret_post' | 'client_secret_basic' = 'none'): OAuthClientProvider & { lastAuthorizationUrl?: URL } {
  let info: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  let tokens: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  let verifier = '';
  const p: OAuthClientProvider & { lastAuthorizationUrl?: URL } = {
    get redirectUrl() { return redirect; },
    get clientMetadata() { return { client_name: 'Test MCP client', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method }; },
    clientInformation: () => info,
    saveClientInformation: (i) => { info = i; },
    tokens: () => tokens,
    saveTokens: (t) => { tokens = t; },
    redirectToAuthorization: (u) => { p.lastAuthorizationUrl = u; },
    saveCodeVerifier: (v) => { verifier = v; },
    codeVerifier: () => verifier,
  };
  return p;
}

/** What a person does in the browser: Cordon's consent screen, then the company sign-in page. */
async function signInInBrowser(authorizationUrl: URL, person: string, decision: 'allow' | 'deny' = 'allow'): Promise<URL> {
  const consent = await fetch(authorizationUrl, { redirect: 'manual' });
  expect(consent.status).toBe(200);
  // The consent form's answer redirects to the company IdP (or back to the client), so the page's
  // form-action must allow both, or the browser blocks the redirect.
  const formAction = /form-action ([^;]+)/.exec(consent.headers.get('content-security-policy') ?? '')?.[1] ?? '';
  expect(formAction.split(' ')).toEqual(expect.arrayContaining(["'self'", new URL(IDP).origin, new URL(authorizationUrl.searchParams.get('redirect_uri')!).origin]));
  const html = await consent.text();
  expect(html).toContain('Test MCP client');
  const cookie = (consent.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1] ?? '';
  const toIdp = await fetch(`${BROKER}/authorize/consent`, { method: 'POST', redirect: 'manual', headers: { cookie }, body: new URLSearchParams({ request: field('request'), csrf: field('csrf'), decision }) });
  const next = new URL(toIdp.headers.get('location') ?? '');
  if (decision === 'deny') return next;
  expect(next.origin).toBe(IDP);
  const login = await fetch(`${IDP}/authorize`, {
    method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ client_id: next.searchParams.get('client_id') ?? '', redirect_uri: next.searchParams.get('redirect_uri') ?? '', state: next.searchParams.get('state') ?? '', code_challenge: next.searchParams.get('code_challenge') ?? '', nonce: next.searchParams.get('nonce') ?? '', sub: person }),
  });
  const back = await fetch(login.headers.get('location') ?? '', { redirect: 'manual' });
  return new URL(back.headers.get('location') ?? '');
}

async function signedInClient(person: string, method: 'none' | 'client_secret_post' | 'client_secret_basic' = 'none') {
  const provider = memoryProvider('http://127.0.0.1:65530/callback', method);
  expect(await auth(provider, { serverUrl: `${MCP}/mcp` })).toBe('REDIRECT');
  const back = await signInInBrowser(provider.lastAuthorizationUrl!, person);
  expect(back.searchParams.get('iss')).toBe(BROKER);
  expect(await auth(provider, { serverUrl: `${MCP}/mcp`, authorizationCode: back.searchParams.get('code')!, iss: back.searchParams.get('iss')! })).toBe('AUTHORIZED');
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${MCP}/mcp`), { authProvider: provider }));
  return { client, provider };
}

describe('MCP sign-in per employee', () => {
  it('points an unauthenticated client at Cordon\'s authorization server', async () => {
    const res = await fetch(`${MCP}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${MCP}/.well-known/oauth-protected-resource/mcp"`);
    const meta = (await (await fetch(`${MCP}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[] };
    expect(meta).toMatchObject({ resource: `${MCP}/mcp`, authorization_servers: [BROKER] });
    const as = (await (await fetch(`${BROKER}/.well-known/oauth-authorization-server`)).json()) as { registration_endpoint: string; code_challenge_methods_supported: string[] };
    expect(as.registration_endpoint).toBe(`${BROKER}/register`);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('signs a support agent in through the company IdP and renders with their role, logged under their name', async () => {
    const { client } = await signedInClient('sam@northwind');
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('invoices');
    const r = await client.callTool({ name: 'invoices', arguments: { customer: 'LUMEN-114' } });
    expect(r.isError).not.toBe(true);
    expect(JSON.stringify(r.content)).toContain('NW-1001');
    const log = await store.listAudit('northwind');
    expect(log.at(-1)).toMatchObject({ kind: 'render', actor: { userId: 'sam@northwind', roles: ['support'] }, surface: 'mcp' });
    // People read "through Test MCP client": the name the client registered with, carried on the exchanged token.
    expect(log.at(-1)?.actor.agentName).toBe('Test MCP client');
    await client.close();
  });

  it('never lets the MCP client\'s token reach the proxy, and the proxy refuses it if sent directly', async () => {
    const { provider } = await signedInClient('fiona@northwind');
    const mcpToken = (await provider.tokens())!.access_token;
    const direct = await fetch(`${PROXY}/v1/render`, { method: 'POST', headers: { authorization: `Bearer ${mcpToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ widget: 'invoices', params: {} }) });
    expect(direct.status).toBe(401);
    // Without the MCP server's secret the exchange is refused.
    const ex = await fetch(`${BROKER}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: mcpToken, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', client_id: 'cordon-mcp', client_secret: 'wrong' }) });
    expect(ex.status).toBe(401);
  });

  it('refreshes once per refresh token, and ends the sign-in when one is replayed', async () => {
    const { provider } = await signedInClient('sam@northwind');
    const first = (await provider.tokens())!;
    const info = (await provider.clientInformation())!;
    const refresh = (rt: string) => fetch(`${BROKER}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: info.client_id }) });
    const r1 = await refresh(first.refresh_token!);
    expect(r1.status).toBe(200);
    const second = (await r1.json()) as { refresh_token: string };
    expect((await refresh(first.refresh_token!)).status).toBe(400);
    // The replay ended the whole sign-in: the newer refresh token no longer works either.
    expect((await refresh(second.refresh_token)).status).toBe(400);
  });

  it('sends the person back with access_denied when they cancel on Cordon\'s consent screen', async () => {
    const provider = memoryProvider('http://127.0.0.1:65530/callback');
    expect(await auth(provider, { serverUrl: `${MCP}/mcp` })).toBe('REDIRECT');
    const back = await signInInBrowser(provider.lastAuthorizationUrl!, 'sam@northwind', 'deny');
    expect(back.searchParams.get('error')).toBe('access_denied');
  });

  it('registers clients that ask for a secret (as Claude does), and holds them to it', async () => {
    for (const method of ['client_secret_post', 'client_secret_basic'] as const) {
      const { client, provider } = await signedInClient('sam@northwind', method);
      const info = await provider.clientInformation();
      expect(info?.client_secret).toBeTruthy();
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      await client.close();
      // The refresh token alone is not enough without the client's secret.
      const tokens = await provider.tokens();
      const res = await fetch(`${BROKER}/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens!.refresh_token!, client_id: info!.client_id, client_secret: 'wrong' }) });
      expect(res.status).toBe(401);
    }
  });

  it('refuses registrations that would redirect somewhere unsafe', async () => {
    const reg = (uris: string[], extra: Record<string, unknown> = {}) => fetch(`${BROKER}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: uris, ...extra }) });
    expect((await reg(['http://evil.example/cb'])).status).toBe(400);
    expect((await reg(['javascript:alert(1)'])).status).toBe(400);
    expect((await reg(['https://claude.ai/api/mcp/auth_callback'], { token_endpoint_auth_method: 'private_key_jwt' })).status).toBe(400);
    expect((await reg(['https://claude.ai/api/mcp/auth_callback'])).status).toBe(201);
    // An unregistered redirect is never followed.
    const bad = await fetch(`${BROKER}/authorize?client_id=nope&redirect_uri=https%3A%2F%2Fevil.example&response_type=code&code_challenge=x&code_challenge_method=S256`, { redirect: 'manual' });
    expect(bad.status).toBe(400);
  });
});

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { importJWK, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildAcme, decide } from './server';

const URL_ = 'https://acme.test';
const acme = () => buildAcme({ publicUrl: URL_, cordonUrl: 'https://cordon.test', cordonConsoleUrl: 'https://cordon.test', password: 'pw-123', billingKey: 'bk', policySecret: 'ps', flagsToken: 'ft', flagsOff: ['credits_panel'] });
const form = (o: Record<string, string>) => ({ headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(o).toString() });

describe("Acme's sign-in", () => {
  it('signs a person in with code and PKCE, and the access token is for Cordon with their roles', async () => {
    const app = await acme();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = { client_id: 'acme-portal', redirect_uri: `${URL_}/`, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's1', nonce: 'n1' };
    const page = await app.inject({ url: `/idp/authorize?${new URLSearchParams(q).toString()}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Sign in');
    const wrong = await app.inject({ method: 'POST', url: '/idp/authorize', ...form({ ...q, email: 'sam@northwind.example', password: 'nope' }) });
    expect(wrong.statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/idp/authorize', ...form({ ...q, email: 'SAM@northwind.example', password: 'pw-123' }) });
    expect(ok.statusCode).toBe(302);
    const back = new URL(String(ok.headers.location));
    expect(back.origin + back.pathname).toBe(`${URL_}/`);
    expect(back.searchParams.get('state')).toBe('s1');
    const code = back.searchParams.get('code') ?? '';
    const bad = await app.inject({ method: 'POST', url: '/idp/token', ...form({ grant_type: 'authorization_code', client_id: 'acme-portal', code, redirect_uri: `${URL_}/`, code_verifier: 'x'.repeat(43) }) });
    expect(bad.statusCode).toBe(400);
    const t = await app.inject({ method: 'POST', url: '/idp/token', headers: { origin: URL_, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'acme-portal', code, redirect_uri: `${URL_}/`, code_verifier: verifier }).toString() });
    expect(t.statusCode).toBe(200);
    expect(t.headers['access-control-allow-origin']).toBe(URL_);
    const jwks = (await app.inject('/idp/jwks')).json() as { keys: object[] };
    const key = await importJWK(jwks.keys[0] as never, 'RS256');
    const { payload } = await jwtVerify((t.json() as { access_token: string }).access_token, key, { issuer: `${URL_}/idp`, audience: 'cordon' });
    expect(payload).toMatchObject({ sub: 'u-sam', email: 'sam@northwind.example', roles: ['support'], tid: 'northwind' });
    const id = await jwtVerify((t.json() as { id_token: string }).id_token, key, { audience: 'acme-portal' });
    expect(id.payload.nonce).toBe('n1');
  });

  it('refuses an unknown client or redirect, and lets only the test client use a password', async () => {
    const app = await acme();
    expect((await app.inject({ url: '/idp/authorize?client_id=acme-portal&redirect_uri=https://evil.test/&response_type=code&code_challenge=x&code_challenge_method=S256' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/idp/token', ...form({ grant_type: 'password', client_id: 'acme-portal', username: 'ada@acme.example', password: 'pw-123' }) })).statusCode).toBe(400);
    const t = await app.inject({ method: 'POST', url: '/idp/token', ...form({ grant_type: 'password', client_id: 'acme-agent', username: 'ada@acme.example', password: 'pw-123' }) });
    expect(t.statusCode).toBe(200);
    const d = (await app.inject('/idp/.well-known/openid-configuration')).json() as { issuer: string; token_endpoint: string };
    expect(d.issuer).toBe(`${URL_}/idp`);
    expect(d.token_endpoint).toBe(`${URL_}/idp/token`);
  });
});

describe("Acme's answers to Cordon", () => {
  it('grants by role, only for Acme Billing customers and Acme\'s own Cordon admins', () => {
    expect(decide({ subject: { roles: ['support'] }, tenantId: 'northwind', action: 'refunds:create' }).allow).toBe(true);
    expect(decide({ subject: { roles: ['viewer'] }, tenantId: 'globex', action: 'refunds:create' })).toMatchObject({ allow: false, ruleCode: 'acme.no-grant' });
    expect(decide({ subject: { roles: ['cordon_admin'] }, tenantId: 'acme', action: 'cordon:usage.read.all' }).allow).toBe(true);
    // Acme runs Cordon as a backoffice: its staff see counts per customer, never a customer's log.
    expect(decide({ subject: { roles: ['cordon_admin'] }, tenantId: 'acme', action: 'cordon:audit.read.all' }).allow).toBe(false);
    expect(decide({ subject: { roles: ['cordon_admin'] }, tenantId: 'acme', action: 'cordon:audit.read' }).allow).toBe(false);
    expect(decide({ subject: { roles: ['support'] }, tenantId: 'acme', action: 'refunds:create' })).toMatchObject({ allow: false, ruleCode: 'acme.staff' });
    expect(decide({ subject: { roles: ['cordon_admin'] }, tenantId: 'other', action: 'cordon:audit.read' }).allow).toBe(false);
    expect(decide(null).allow).toBe(false);
  });

  it('answers a signed policy question, refuses an unsigned one, and serves flags to the token holder', async () => {
    const app = await acme();
    const body = JSON.stringify({ subject: { id: 'u-fiona', roles: ['finance_manager'] }, tenantId: 'northwind', action: 'cordon:audit.read', resource: {}, context: {} });
    const sig = `sha256=${createHmac('sha256', 'ps').update(body).digest('hex')}`;
    expect((await app.inject({ method: 'POST', url: '/cordon/policy', headers: { 'content-type': 'application/json', 'x-cordon-signature': sig }, payload: body })).json()).toMatchObject({ allow: true });
    expect((await app.inject({ method: 'POST', url: '/cordon/policy', headers: { 'content-type': 'application/json', 'x-cordon-signature': 'sha256=00' }, payload: body })).statusCode).toBe(401);
    const flag = (key: string, token = 'ft') => app.inject({ method: 'POST', url: '/cordon/flags', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, payload: JSON.stringify({ key, context: { tenantId: 'northwind', targetingKey: 'u-sam', roles: [] } }) });
    expect((await flag('refunds_v2')).json()).toEqual({ value: true });
    expect((await flag('credits_panel')).json()).toEqual({ value: false });
    expect((await flag('refunds_v2', 'wrong')).statusCode).toBe(401);
  });

  it('serves its billing API to Cordon with the service key, and its portal settings', async () => {
    const app = await acme();
    const inv = await app.inject({ url: '/invoices?customer=LUMEN-114', headers: { authorization: 'Bearer bk', 'x-tenant-id': 'northwind' } });
    expect(inv.statusCode).toBe(200);
    expect(JSON.stringify(inv.json())).toContain('NW-1001');
    // An agent asks by the customer's name, in its own casing.
    const byName = await app.inject({ url: '/invoices?customer=Lumen%20labs', headers: { authorization: 'Bearer bk', 'x-tenant-id': 'northwind' } });
    expect((byName.json() as { number: string }[]).map((i) => i.number)).toEqual(['NW-1001', 'NW-1002']);
    expect((await app.inject({ url: '/invoices', headers: { authorization: 'Bearer nope', 'x-tenant-id': 'northwind' } })).statusCode).toBe(401);
    expect((await app.inject('/acme-config.json')).json()).toEqual({ issuer: `${URL_}/idp`, clientId: 'acme-portal', cordonUrl: 'https://cordon.test', cordonConsoleUrl: 'https://cordon.test' });
  });

  it("lets only Acme's own admins switch a customer's flag or a grant, and tells Cordon", async () => {
    const sent: { url: string; body: string; auth: string }[] = [];
    const fake = (async (url: URL | string, init?: RequestInit) => {
      sent.push({ url: String(url), body: String(init?.body), auth: new Headers(init?.headers).get('authorization') ?? '' });
      return new Response('{}', { status: 202 });
    }) as typeof fetch;
    const app = await buildAcme({ publicUrl: URL_, cordonUrl: 'https://cordon.test', password: 'pw-123', billingKey: 'bk', policySecret: 'ps', flagsToken: 'ft', changesSecret: 'hook-secret', fetch: fake });
    const tokenOf = async (username: string) => ((await app.inject({ method: 'POST', url: '/idp/token', ...form({ grant_type: 'password', client_id: 'acme-agent', username, password: 'pw-123' }) })).json() as { access_token: string }).access_token;
    const ada = await tokenOf('ada@acme.example');
    const sam = await tokenOf('sam@northwind.example');
    expect((await app.inject({ url: '/acme-admin/settings' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/acme-admin/settings', headers: { authorization: `Bearer ${sam}` } })).statusCode).toBe(403);
    const off = await app.inject({ method: 'POST', url: '/acme-admin/flags', headers: { authorization: `Bearer ${ada}` }, payload: { tenant: 'northwind', flag: 'refunds_v2', value: false } });
    expect(off.json()).toMatchObject({ told: true });
    expect(sent[0]).toMatchObject({ url: 'https://cordon.test/v1/changes', auth: 'Bearer hook-secret' });
    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({ reason: 'flags', tenant: 'northwind' });
    const flag = (tenantId: string) => app.inject({ method: 'POST', url: '/cordon/flags', headers: { 'content-type': 'application/json', authorization: 'Bearer ft' }, payload: JSON.stringify({ key: 'refunds_v2', context: { tenantId } }) });
    expect((await flag('northwind')).json()).toEqual({ value: false });
    expect((await flag('globex')).json()).toEqual({ value: true });
    await app.inject({ method: 'POST', url: '/acme-admin/support-refunds', headers: { authorization: `Bearer ${ada}` }, payload: { value: false } });
    const body = JSON.stringify({ subject: { roles: ['support'] }, tenantId: 'globex', action: 'refunds:create' });
    const sig = `sha256=${createHmac('sha256', 'ps').update(body).digest('hex')}`;
    expect((await app.inject({ method: 'POST', url: '/cordon/policy', headers: { 'content-type': 'application/json', 'x-cordon-signature': sig }, payload: body })).json()).toMatchObject({ allow: false });
  });

  it("signs people in for Cordon's broker, a confidential client that must present its secret", async () => {
    const app = await buildAcme({ publicUrl: URL_, cordonUrl: 'https://cordon.test', password: 'pw-123', billingKey: 'bk', policySecret: 'ps', flagsToken: 'ft', broker: { url: 'https://auth.cordon.test', secret: 's'.repeat(32) } });
    const verifier = 'v'.repeat(43);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const redirect = 'https://auth.cordon.test/callback';
    const ok = await app.inject({ method: 'POST', url: '/idp/authorize', ...form({ client_id: 'cordon-broker', redirect_uri: redirect, code_challenge: challenge, state: 's', email: 'sam@northwind.example', password: 'pw-123' }) });
    expect(ok.statusCode).toBe(302);
    const code = new URL(String(ok.headers.location)).searchParams.get('code') ?? '';
    const ask = (secret: string) => app.inject({ method: 'POST', url: '/idp/token', ...form({ grant_type: 'authorization_code', client_id: 'cordon-broker', client_secret: secret, code, redirect_uri: redirect, code_verifier: verifier }) });
    expect((await ask('wrong')).statusCode).toBe(401);
    const t = await ask('s'.repeat(32));
    expect(t.statusCode).toBe(200);
    expect(t.json()).toHaveProperty('id_token');
  });
});

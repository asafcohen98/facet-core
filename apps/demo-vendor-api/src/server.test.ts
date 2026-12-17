import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { API_SECURITY_HEADERS, buildServer } from './server';
import { INJECTION_ALERT } from './seed';
import { ACME, BOREALIS, fixedClock, validator } from './test-helpers';
import type { SchemaName } from './schemas';

describe('demo-vendor-api: probes and headers', () => {
  const app = buildServer({ clock: fixedClock });
  afterAll(() => app.close());

  it('answers health and readiness probes', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok', service: 'demo-vendor-api' });
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
  });

  it('sends baseline security headers on every response, including errors', async () => {
    for (const [url, headers] of [['/healthz', {}], ['/nope', {}], ['/hosts', {}], ['/hosts', ACME]] as const) {
      const res = await app.inject({ method: 'GET', url, headers });
      for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
        if (name === 'cache-control' && res.statusCode === 200 && url === '/hosts') continue;
        expect(res.headers[name], `${url} ${name}`).toBe(value);
      }
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('returns JSON errors for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'not_found', message: 'no such route' } });
  });
});

describe('demo-vendor-api: API', () => {
  let app: FastifyInstance;
  beforeEach(() => {
    app = buildServer({ clock: fixedClock });
    return () => app.close();
  });

  const get = (url: string, headers: Record<string, string> = ACME) => app.inject({ method: 'GET', url, headers });
  const post = (url: string, payload?: object, headers: Record<string, string> = ACME) =>
    app.inject({ method: 'POST', url, headers, ...(payload ? { payload } : {}) });

  it('serves its OpenAPI document without auth', async () => {
    const res = await get('/openapi.json', {});
    expect(res.statusCode).toBe(200);
    expect(res.json().openapi).toBe('3.1.0');
  });

  it('rejects missing, malformed and wrong API keys with 401', async () => {
    for (const headers of [{}, { authorization: 'hv_demo_acme_bank_local_only' }, { authorization: 'Bearer wrong' }]) {
      const res = await get('/hosts', headers);
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer realm="halvard"');
      expect(res.json().error.code).toBe('unauthorized');
    }
  });

  const lists: [string, SchemaName][] = [
    ['/hosts', 'HostPage'],
    ['/alerts', 'AlertPage'],
    ['/vulnerabilities', 'VulnerabilityPage'],
    ['/users', 'UserPage'],
  ];

  it.each(lists)('GET %s matches its published schema', async (url, schema) => {
    const res = await get(`${url}?limit=200`);
    expect(res.statusCode).toBe(200);
    const validate = validator(schema);
    expect(validate(res.json()), JSON.stringify(validate.errors)).toBe(true);
  });

  it('serves detail endpoints that match their schemas', async () => {
    const pairs: [string, SchemaName, SchemaName][] = [
      ['/hosts', 'HostPage', 'HostDetail'],
      ['/alerts', 'AlertPage', 'Alert'],
      ['/vulnerabilities', 'VulnerabilityPage', 'Vulnerability'],
      ['/users', 'UserPage', 'User'],
    ];
    for (const [url, , detail] of pairs) {
      const first = (await get(`${url}?limit=1`)).json().data[0];
      const res = await get(`${url}/${first.id}`);
      expect(res.statusCode).toBe(200);
      const validate = validator(detail);
      expect(validate(res.json()), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('paginates with a cursor', async () => {
    const p1 = (await get('/hosts?limit=100')).json();
    const p2 = (await get(`/hosts?limit=100&cursor=${p1.next_cursor}`)).json();
    expect(p1.data).toHaveLength(100);
    expect(p2.data).toHaveLength(50);
    expect(p2.next_cursor).toBeNull();
    expect((await get('/hosts?cursor=nope')).statusCode).toBe(400);
    expect((await get('/hosts?limit=999')).statusCode).toBe(400);
    expect((await get('/alerts?severity=apocalyptic')).statusCode).toBe(400);
  });

  it('isolates and releases a host, with 409 on repeats and 404 on unknown ids', async () => {
    const host = (await get('/hosts?status=online&limit=1')).json().data[0];
    const iso = await post(`/hosts/${host.id}/isolate`, { reason: 'Active incident INC-2041' });
    expect(iso.statusCode).toBe(200);
    expect(iso.json().status).toBe('isolated');
    expect((await get(`/hosts/${host.id}`)).json().status).toBe('isolated');
    expect((await post(`/hosts/${host.id}/isolate`)).statusCode).toBe(409);
    expect((await post(`/hosts/${host.id}/release`)).json().status).toBe('online');
    expect((await post('/hosts/hst_doesnotexist/isolate')).statusCode).toBe(404);
  });

  it('accepts actions with no body, and rejects malformed ones', async () => {
    const host = (await get('/hosts?status=online&limit=1')).json().data[0];
    expect((await post(`/hosts/${host.id}/isolate`)).statusCode).toBe(200);
    const tooLong = await post(`/hosts/${host.id}/release`, { reason: 'x'.repeat(501) });
    expect(tooLong.statusCode).toBe(200); // release takes no body; extra fields are ignored
    const other = (await get('/hosts?status=online&limit=1')).json().data[0];
    expect((await post(`/hosts/${other.id}/isolate`, { reason: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await get('/hosts/..%2fetc')).statusCode).toBe(400);
  });

  it('resolves an alert and revokes sessions', async () => {
    const alert = (await get('/alerts?status=open&limit=1')).json().data[0];
    const res = await post(`/alerts/${alert.id}/resolve`, { resolution_note: 'Approved admin tool' });
    expect(res.json()).toMatchObject({ status: 'resolved', resolution_note: 'Approved admin tool' });
    expect((await post(`/alerts/${alert.id}/resolve`)).statusCode).toBe(409);

    const user = (await get('/users?limit=200')).json().data.find((u: { active_sessions: number }) => u.active_sessions > 0);
    const revoke = await post(`/users/${user.id}/revoke-sessions`);
    expect(revoke.json()).toMatchObject({ user_id: user.id, revoked_sessions: user.active_sessions });
  });

  it('returns attacker-controlled alert text verbatim, as JSON data', async () => {
    const res = await get(`/alerts/${INJECTION_ALERT.id}`);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json().description).toContain(INJECTION_ALERT.text);
  });

  it('scopes every list to the caller\'s org, even for shared hostnames', async () => {
    const a = (await get('/alerts?hostname=dc-01&limit=200')).json().data;
    const b = (await get('/alerts?hostname=dc-01&limit=200', BOREALIS)).json().data;
    const aIds = new Set(a.map((x: { id: string }) => x.id));
    expect(b.some((x: { id: string }) => aIds.has(x.id))).toBe(false);
  });

  it('supports ETags and marks per-org data as private', async () => {
    const first = await get('/hosts?limit=5');
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^W\//);
    expect((await get('/hosts?limit=5', { ...ACME, 'if-none-match': etag })).statusCode).toBe(304);
    // An ETag from one org never validates another org's response.
    expect((await get('/hosts?limit=5', { ...BOREALIS, 'if-none-match': etag })).statusCode).toBe(200);
  });

  it('rate-limits per API key with standard headers', async () => {
    const limited = buildServer({ clock: fixedClock, rateLimit: 3 });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await limited.inject({ method: 'GET', url: '/hosts?limit=1', headers: ACME })).statusCode);
      expect(codes).toEqual([200, 200, 200, 429]);
      const res = await limited.inject({ method: 'GET', url: '/hosts?limit=1', headers: ACME });
      expect(res.headers['retry-after']).toBe('60');
      expect(res.headers['x-ratelimit-remaining']).toBe('0');
      expect(res.json().error.code).toBe('rate_limited');
      // Other orgs have their own budget.
      expect((await limited.inject({ method: 'GET', url: '/hosts?limit=1', headers: BOREALIS })).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });

  it('rejects oversized bodies', async () => {
    const host = (await get('/hosts?status=online&limit=1')).json().data[0];
    const res = await app.inject({
      method: 'POST',
      url: `/hosts/${host.id}/isolate`,
      headers: { ...ACME, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'x'.repeat(2_000_000) }),
    });
    expect(res.statusCode).toBe(413);
  });
});

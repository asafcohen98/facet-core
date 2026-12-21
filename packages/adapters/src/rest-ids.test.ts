// An API that names the record id its own way (`{alertId}`) works from its OpenAPI file as it is.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPath, createRestBackend, opsFromOpenApi } from './index';

describe('record ids in path parameters', () => {
  it('puts the record id in the one path parameter left unfilled', () => {
    expect(buildPath('/v2/alerts/{alertId}/resolve', { id: 'a 1' }).path).toBe('/v2/alerts/a%201/resolve');
    expect(buildPath('/customers/{customer}/alerts/{alertId}', { customer: 'nw', id: 'a1' }).path).toBe('/customers/nw/alerts/a1');
    expect(buildPath('/invoices/{id}', { id: 'i1' }).path).toBe('/invoices/i1');
    expect(() => buildPath('/a/{x}/b/{y}', { id: 'a1' })).toThrow(/missing path parameter/);
  });

  it('calls a generated action against the API\'s own paths and body keys', async () => {
    const ops = opsFromOpenApi(readFileSync(new URL('../../manifest/fixtures/alerts.openapi.yaml', import.meta.url), 'utf8'));
    const calls: { url: string; method: string; body: string }[] = [];
    const backend = createRestBackend({
      baseUrl: 'https://watchpost.example', serviceKey: 'k', ops,
      fetch: (async (url: URL | string, init?: RequestInit) => {
        calls.push({ url: String(url), method: init?.method ?? 'GET', body: String(init?.body ?? '') });
        return new Response(JSON.stringify({ id: 'a1', status: 'resolved' }), { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const res = await backend.execute('resolveAlert', { id: 'a1', resolution: 'duplicate', note: 'same as a0' }, { tenantId: 't', userId: 'u' });
    expect(res.ok).toBe(true);
    expect(calls[0]).toEqual({ url: 'https://watchpost.example/v2/alerts/a1/resolve', method: 'POST', body: JSON.stringify({ resolution: 'duplicate', note: 'same as a0' }) });
  });
});

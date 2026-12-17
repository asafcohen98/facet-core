import { afterAll, describe, expect, it } from 'vitest';
import { API_SECURITY_HEADERS, buildServer } from './server';

describe('demo-vendor-api server', () => {
  const app = buildServer();
  afterAll(() => app.close());

  it('answers health and readiness probes', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok', service: 'demo-vendor-api' });

    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
  });

  it('sends baseline security headers on every response, including 404s', async () => {
    for (const url of ['/healthz', '/nope']) {
      const res = await app.inject({ method: 'GET', url });
      for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
        expect(res.headers[name]).toBe(value);
      }
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('returns 404 for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
  });
});

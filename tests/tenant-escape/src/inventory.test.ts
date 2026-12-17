import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { collectRoutes, uncoveredRoutes } from './inventory';

describe('route inventory guard', () => {
  it('catches a new tenant-scoped route with no case', async () => {
    const routes = await collectRoutes(() => {
      const app = Fastify();
      app.register(async (i) => {
        i.get('/healthz', async () => ({}));
        i.get('/hosts/:id', async () => ({}));
      });
      return app;
    });
    expect(uncoveredRoutes(routes, new Set(['GET /healthz']), new Set())).toEqual([
      'GET /hosts/:id',
      'HEAD /hosts/:id',
    ]);
  });

  it('passes once the route has a case', () => {
    expect(uncoveredRoutes(['GET /hosts/:id'], new Set(), new Set(['GET /hosts/:id']))).toEqual([]);
  });
});

describe('HEAD routes', () => {
  it('are covered by their GET route', () => {
    expect(uncoveredRoutes(['HEAD /hosts', 'GET /hosts'], new Set(), new Set(['GET /hosts']))).toEqual([]);
    expect(uncoveredRoutes(['HEAD /healthz'], new Set(['GET /healthz']), new Set())).toEqual([]);
  });
});

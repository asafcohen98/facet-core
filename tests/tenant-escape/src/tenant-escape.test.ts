import { describe, expect, it } from 'vitest';
import { cases } from './cases';
import { collectRoutes, samplePath, uncoveredRoutes } from './inventory';
import { services } from './services';

describe('tenant-escape: route inventory', () => {
  for (const [name, svc] of Object.entries(services)) {
    it(`${name}: every route is public or has a tenant-escape case`, async () => {
      const routes = await collectRoutes(svc.build);
      expect(routes.length).toBeGreaterThan(0);
      const covered = new Set(cases.filter((c) => c.service === name).map((c) => c.route));
      expect(uncoveredRoutes(routes, new Set(Object.keys(svc.publicRoutes)), covered)).toEqual([]);
    });
  }

  it('every case names a known service that has tenant credentials', () => {
    for (const c of cases) {
      expect(Object.keys(services)).toContain(c.service);
      expect(services[c.service]!.tenants, c.service).toBeDefined();
    }
  });
});

describe('tenant-escape: unauthenticated access', () => {
  for (const [name, svc] of Object.entries(services)) {
    it(`${name}: every non-public route refuses requests without credentials`, async () => {
      const routes = (await collectRoutes(svc.build)).filter((r) => !r.startsWith('HEAD ') && !(r in svc.publicRoutes));
      const app = svc.build();
      try {
        for (const r of routes) {
          const res = await app.inject({ method: r.split(' ')[0] as 'GET', url: samplePath(r) });
          expect(res.statusCode, r).toBe(401);
        }
      } finally {
        await app.close();
      }
    });
  }
});

describe('tenant-escape: cross-tenant attempts', () => {
  for (const c of cases) {
    it(`${c.service} ${c.route}: ${c.description}`, async () => {
      const svc = services[c.service]!;
      const app = svc.build();
      try {
        await app.ready();
        await c.attempt(app, svc.tenants!);
      } finally {
        await app.close();
      }
    });
  }
});

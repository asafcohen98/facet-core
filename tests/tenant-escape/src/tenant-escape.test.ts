import { describe, expect, it } from 'vitest';
import { cases, type TenantFixture } from './registry';
import { collectRoutes, uncoveredRoutes } from './inventory';
import { publicRoutes, services } from './services';

const fixture: TenantFixture = {
  tenantA: { id: 'tenant-a', session: '' },
  tenantB: { id: 'tenant-b', session: '' },
};

describe('tenant-escape: route inventory', () => {
  for (const [name, build] of Object.entries(services)) {
    it(`${name}: every route is public or has a tenant-escape case`, async () => {
      const routes = await collectRoutes(build);
      expect(routes.length).toBeGreaterThan(0);
      const covered = new Set(cases.filter((c) => c.service === name).map((c) => c.route));
      expect(uncoveredRoutes(routes, publicRoutes, covered)).toEqual([]);
    });
  }

  it('every case names a known service', () => {
    for (const c of cases) expect(Object.keys(services)).toContain(c.service);
  });
});

describe('tenant-escape: cross-tenant attempts', () => {
  it.skipIf(cases.length > 0)('has no tenant-scoped routes yet (M0)', () => {
    expect(cases).toEqual([]);
  });

  for (const c of cases) {
    it(`${c.service} ${c.route}: ${c.description}`, async () => {
      const app = services[c.service]!();
      try {
        await app.ready();
        await c.attempt(app, fixture);
      } finally {
        await app.close();
      }
    });
  }
});

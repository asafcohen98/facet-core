import type { FastifyInstance } from 'fastify';
import { buildServer as buildGateway } from '@facet/gateway';
import { buildServer as buildMcpServer } from '@facet/mcp-server';
import { buildServer as buildDemoVendorApi } from '@facet-app/demo-vendor-api';
import { DEMO_API_KEYS } from '@facet-app/demo-vendor-api/auth';
import type { TenantFixture } from './registry';

export interface ServiceUnderTest {
  build: () => FastifyInstance;
  /** Routes that carry no tenant data at all, each with the reason. Keep tiny. */
  publicRoutes: Readonly<Record<string, string>>;
  /** Credentials for two tenants, once the service has authenticated routes. */
  tenants?: TenantFixture;
}

const probes = {
  'GET /healthz': 'liveness probe, static body',
  'GET /readyz': 'readiness probe, static body',
};

/**
 * Every HTTP service in the repo. Adding a service without listing it here
 * means its routes escape the inventory check: add it here first.
 */
export const services: Record<string, ServiceUnderTest> = {
  gateway: { build: () => buildGateway(), publicRoutes: probes },
  'mcp-server': { build: () => buildMcpServer(), publicRoutes: probes },
  'demo-vendor-api': {
    build: () => buildDemoVendorApi(),
    publicRoutes: { ...probes, 'GET /openapi.json': 'the published API description, identical for every org' },
    tenants: {
      a: { name: 'Acme Bank', headers: { authorization: `Bearer ${DEMO_API_KEYS['acme-bank']}` } },
      b: { name: 'Borealis Credit Union', headers: { authorization: `Bearer ${DEMO_API_KEYS['borealis-cu']}` } },
    },
  },
};

import type { FastifyInstance } from 'fastify';
import { buildServer as buildGateway } from '@facet/gateway';
import { ALL_TEST_ELEMENTS, TEST_IDS, TEST_VENDOR_KEY, createTestGateway } from '@facet/gateway/testing';
import { buildTestMcpServer } from '@facet/mcp-server/testing';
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

// One test gateway (memory stores, fake upstream) shared by every build, so these tokens stay valid.
const gw = await createTestGateway();
const acmeLead = await gw.mint('acme', 'acme-lead', 'soc-lead', ALL_TEST_ELEMENTS);
const borealisLead = await gw.mint('borealis', 'bcu-lead', 'soc-lead', ALL_TEST_ELEMENTS);

// The MCP server reaches that same gateway in-process; its people authenticate with these tokens.
const gatewayForMcp = buildGateway(gw.deps);
await gatewayForMcp.ready();
export const MCP_TOKENS = { acme: 'fct_mcp_test_acme_lead_0123456789', borealis: 'fct_mcp_test_bcu_lead_0123456789a' } as const;
const mcpUsers = {
  [MCP_TOKENS.acme]: { tenantId: TEST_IDS.acme, userId: 'acme-lead', role: 'soc-lead' },
  [MCP_TOKENS.borealis]: { tenantId: TEST_IDS.borealis, userId: 'bcu-lead', role: 'soc-lead' },
};

/**
 * Every HTTP service in the repo. Adding a service without listing it here
 * means its routes escape the inventory check: add it here first.
 */
export const services: Record<string, ServiceUnderTest> = {
  gateway: {
    build: () => buildGateway(gw.deps),
    publicRoutes: {
      ...probes,
      'GET /.well-known/jwks.json': 'the public signing key; no tenant data',
      'OPTIONS *': 'CORS preflight; answers with headers only',
    },
    tenants: {
      a: { name: 'Acme Bank', headers: { authorization: `Bearer ${acmeLead}` } },
      b: { name: 'Borealis Credit Union', headers: { authorization: `Bearer ${borealisLead}` } },
    },
  },
  'mcp-server': {
    build: () => buildTestMcpServer(gatewayForMcp, TEST_VENDOR_KEY, mcpUsers),
    publicRoutes: { ...probes, 'OPTIONS *': 'CORS preflight; answers with headers only' },
    tenants: {
      a: { name: 'Acme Bank', headers: { authorization: `Bearer ${MCP_TOKENS.acme}` } },
      b: { name: 'Borealis Credit Union', headers: { authorization: `Bearer ${MCP_TOKENS.borealis}` } },
    },
  },
  'demo-vendor-api': {
    build: () => buildDemoVendorApi(),
    publicRoutes: { ...probes, 'GET /openapi.json': 'the published API description, identical for every org' },
    tenants: {
      a: { name: 'Acme Bank', headers: { authorization: `Bearer ${DEMO_API_KEYS['acme-bank']}` } },
      b: { name: 'Borealis Credit Union', headers: { authorization: `Bearer ${DEMO_API_KEYS['borealis-cu']}` } },
    },
  },
};

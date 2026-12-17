import type { FastifyInstance } from 'fastify';
import { buildServer as buildGateway } from '@facet/gateway';
import { buildServer as buildMcpServer } from '@facet/mcp-server';
import { buildServer as buildDemoVendorApi } from '@facet-app/demo-vendor-api';

/**
 * Every HTTP service in the repo. Adding a service without listing it here
 * means its routes escape the inventory check: add it here first.
 */
export const services: Record<string, () => FastifyInstance> = {
  gateway: () => buildGateway(),
  'mcp-server': () => buildMcpServer(),
  'demo-vendor-api': () => buildDemoVendorApi(),
};

/** Routes that carry no tenant data at all. Keep this list tiny and justified. */
export const publicRoutes: ReadonlySet<string> = new Set([
  'GET /healthz', // liveness probe, static body
  'GET /readyz', // readiness probe, static body
  'HEAD /healthz',
  'HEAD /readyz',
]);

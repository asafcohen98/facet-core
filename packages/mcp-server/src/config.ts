// Environment → what the MCP server needs. Development defaults match the rest of the local stack.
import { fileURLToPath } from 'node:url';
import { elementsOf } from './catalog';
import { FacetGateway } from './gateway';
import { tokenAuthenticator, usersFromEnv, type Authenticate } from './identity';
import { appHtmlFor, loadCatalog, readAppTemplate } from './load';
import type { FacetMcpDeps } from './mcp';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const list = (v: string | undefined, d: string) => (v ?? d).split(',').map((s) => s.trim()).filter(Boolean);

export interface McpConfig {
  readonly deps: FacetMcpDeps;
  readonly authenticate: Authenticate;
  readonly allowedOrigins: readonly string[];
  readonly excluded: ReadonlyArray<{ element: string; reason: string }>;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const catalog = loadCatalog(env.FACET_CONFIG_ROOT ?? REPO_ROOT, list(env.FACET_MCP_UPSTREAMS, 'halvard'));
  const gateway = new FacetGateway({
    url: env.FACET_GATEWAY_URL ?? 'http://127.0.0.1:4000',
    vendorKey: env.FACET_VENDOR_KEY ?? 'fct_sk_demo_halvard_local_only',
    elements: elementsOf(catalog),
  });
  return {
    deps: { catalog, gateway, appHtml: appHtmlFor(readAppTemplate()) },
    authenticate: tokenAuthenticator(usersFromEnv(env)),
    allowedOrigins: list(env.FACET_MCP_ALLOWED_ORIGINS, 'http://127.0.0.1:5177'),
    excluded: catalog.excluded,
  };
}

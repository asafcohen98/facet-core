import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertIsolated, opsFromOpenApi } from '@facet/adapters';
import { loadApiDescription, loadGraphqlSchema, loadManifest } from '@facet/manifest';
import { companyAppHtml, companyAppParts, parseCompanyApps } from './company-apps';
import { graphqlBridge } from './graphql-bridge';
import { httpTargets } from './http-bridge';
import { PayloadCache, httpProxyClient } from './mcp';
import { createMcpOAuth } from './oauth';
import { buildServer } from './server';

// A preview, test or demo MCP server never runs with production's secrets (see @facet/adapters environment).
assertIsolated(process.env, { service: 'Cordon\'s MCP server' });
const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const env = (k: string, d: string) => process.env[k] ?? d;
const manifest = loadManifest(readFileSync(env('FACET_MANIFEST', join(root, 'config/manifest.billing.yaml')), 'utf8'));
const appFile = fileURLToPath(new URL('../dist/app.html', import.meta.url));
if (!existsSync(appFile)) throw new Error('run `pnpm --filter @facet/mcp-apps build:app` first');
const template = readFileSync(appFile, 'utf8');
const CONFIG_SLOT = '<!--facet-widget-config-->';
// The widget id is from the manifest (a validated key), so it is safe inside the JSON script element.
const genericApp = (widget: string) => template.replace(CONFIG_SLOT, () => `<script type="application/json" id="facet-widget-config">${JSON.stringify({ widget })}</script>`);
// CORDON_WIDGET_APPS (`invoices=https://app.example.com/cordon/invoices.html,...`) shows the company's own
// component for those widgets instead of the generic one. Data and actions still come through Cordon.
const companyApps = parseCompanyApps(process.env.CORDON_WIDGET_APPS, Object.keys(manifest.widgets));
const appHtml = companyAppHtml(companyApps, genericApp);
// A page too large for one file comes with its parts beside it (<name>.parts.json); its loader asks for them.
const appPart = companyAppParts(companyApps);

// CORDON_BACKEND_OPENAPI (the company API's description, as the proxy reads it) lets a company widget lifted
// with `pnpm widget:extract` call its own API inside the agent: each call the manifest maps goes through the
// gates (facet_http); any other call is refused.
// A GraphQL schema there (SDL or introspection JSON) lets a GraphQL app's own queries through the same way.
const openapiFile = process.env.CORDON_BACKEND_OPENAPI;
const apiText = openapiFile === undefined || openapiFile === '' ? undefined : readFileSync(openapiFile, 'utf8');
const apiOps = apiText === undefined ? undefined : opsFromOpenApi(loadApiDescription(apiText).doc);
const http = apiOps === undefined ? undefined : httpTargets(apiOps, manifest);
const schema = apiText === undefined ? undefined : loadGraphqlSchema(apiText);
const graphql = schema === undefined || apiOps === undefined ? undefined : graphqlBridge(schema, apiOps, manifest);

// CORDON_MCP_RESOURCE (this endpoint's public URL) turns on per-employee sign-in through Cordon's OAuth
// broker (CORDON_MCP_AUTH_ISSUER), with this server's exchange client (CORDON_MCP_CLIENT_ID / _SECRET) and
// the proxy's audience (CORDON_MCP_PROXY_AUDIENCE).
const resource = process.env.CORDON_MCP_RESOURCE;
const required = (k: string) => {
  const v = process.env[k];
  if (v === undefined || v === '') throw new Error(`${k} is required when CORDON_MCP_RESOURCE is set`);
  return v;
};
const oauth = resource === undefined || resource === '' ? undefined : createMcpOAuth({
  resource,
  issuer: required('CORDON_MCP_AUTH_ISSUER'),
  ...(process.env.CORDON_MCP_AUTH_INTERNAL_URL === undefined ? {} : {
    // The broker as this server reaches it (inside the cluster), when that differs from its public issuer URL.
    jwksUrl: `${process.env.CORDON_MCP_AUTH_INTERNAL_URL}/jwks`, tokenUrl: `${process.env.CORDON_MCP_AUTH_INTERNAL_URL}/token`,
  }),
  clientId: required('CORDON_MCP_CLIENT_ID'),
  clientSecret: required('CORDON_MCP_CLIENT_SECRET'),
  proxyAudience: required('CORDON_MCP_PROXY_AUDIENCE'),
});

// CORDON_VIEW_SECRET signs open views' keys; give every instance the same one, so a widget opened on one
// instance can call another.
const cache = new PayloadCache(Date.now, process.env.CORDON_VIEW_SECRET);
const app = buildServer({ logger: true }, {
  deps: { manifest, proxy: httpProxyClient(env('FACET_PROXY_URL', 'http://127.0.0.1:4000')), cache, appHtml, http, graphql, appPart },
  allowedOrigins: env('FACET_MCP_ALLOWED_ORIGINS', 'http://127.0.0.1:5177,http://localhost:5177').split(','),
  ...(oauth === undefined ? {} : { oauth }),
});
await app.listen({ host: env('MCP_HOST', '127.0.0.1'), port: Number(process.env.MCP_PORT ?? process.env.PORT ?? '4100') });

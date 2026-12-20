import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadManifest } from '@facet/manifest';
import { PayloadCache, httpProxyClient } from './mcp';
import { buildServer } from './server';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const env = (k: string, d: string) => process.env[k] ?? d;
const manifest = loadManifest(readFileSync(env('FACET_MANIFEST', join(root, 'config/manifest.billing.yaml')), 'utf8'));
const appFile = fileURLToPath(new URL('../dist/app.html', import.meta.url));
if (!existsSync(appFile)) throw new Error('run `pnpm --filter @facet/mcp-apps build:app` first');
const template = readFileSync(appFile, 'utf8');
const CONFIG_SLOT = '<!--facet-widget-config-->';
// The widget id is from the manifest (a validated key), so it is safe inside the JSON script element.
const appHtml = (widget: string) => template.replace(CONFIG_SLOT, () => `<script type="application/json" id="facet-widget-config">${JSON.stringify({ widget })}</script>`);

const app = buildServer({ logger: true }, {
  deps: { manifest, proxy: httpProxyClient(env('FACET_PROXY_URL', 'http://127.0.0.1:4000')), cache: new PayloadCache(), appHtml },
  allowedOrigins: env('FACET_MCP_ALLOWED_ORIGINS', 'http://127.0.0.1:5177,http://localhost:5177').split(','),
});
await app.listen({ host: env('MCP_HOST', '127.0.0.1'), port: Number(env('MCP_PORT', '4100')) });

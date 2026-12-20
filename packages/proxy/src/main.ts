// Runs Facet's proxy for the demo: the demo company's mocked IdP/policy engine, OpenFeature backed by a
// flagd flag file, and the billing backend's real REST endpoints (apps/billing-api).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlagdProvider } from '@openfeature/flagd-provider';
import { BILLING_REST_OPS, DEMO_FLAGS, createOpenFeatureFlags, createRestBackend } from '@facet/adapters';
import { buildProxy } from './server';
import { createDemoStack, flagdFileWriter } from './demo';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const env = (k: string, d: string) => process.env[k] ?? d;
const manifestText = readFileSync(env('FACET_MANIFEST', join(root, 'config/manifest.billing.yaml')), 'utf8');
const billingUrl = env('BILLING_URL', 'http://127.0.0.1:4200');
const flagFile = env('FACET_FLAGD_FILE', join(root, '.facet/flags.json'));

const write = flagdFileWriter(flagFile);
await write(DEMO_FLAGS);
const flags = await createOpenFeatureFlags(new FlagdProvider({ resolverType: 'in-process', offlineFlagSourcePath: flagFile }));

const backend = Object.assign(
  createRestBackend({ baseUrl: billingUrl, serviceKey: env('BILLING_SERVICE_KEY', 'billing_service_key_local_only'), ops: BILLING_REST_OPS }),
  { reset: async () => void (await fetch(new URL('/demo/reset', billingUrl), { method: 'POST', headers: { authorization: `Bearer ${env('BILLING_SERVICE_KEY', 'billing_service_key_local_only')}`, 'x-tenant-id': 'orbitly' } })) },
);

const { engine, demo } = await createDemoStack({ manifestText, backend, flags: { adapter: flags, write } });
const app = await buildProxy({
  engine,
  ...(env('FACET_DEMO', '1') === '1' ? { demo } : {}),
  allowedOrigins: env('FACET_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5177,http://localhost:5177').split(','),
  logger: true,
});
await app.listen({ host: env('FACET_HOST', '127.0.0.1'), port: Number(env('FACET_PORT', '4000')) });

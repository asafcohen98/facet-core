// Runs Cordon's proxy. FACET_AUTH=demo (the default) runs the live demo: the demo company's mocked IdP and
// policy engine, OpenFeature backed by a flagd flag file it writes, and the /demo routes the console uses.
// FACET_AUTH=oidc connects to the company's own IdP, and FACET_POLICY=opa to its policy engine (see
// docs/connect-your-idp.md), and FACET_STORE=postgres keeps the audit log in Postgres: no demo routes, and
// the flag file (or a flagd service) is the company's.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlagdProvider } from '@openfeature/flagd-provider';
import { BILLING_REST_OPS, DEMO_FLAGS, createOidcAuth, createOpenFeatureFlags, createRestBackend, withPolicy } from '@facet/adapters';
import { createEngine, createMemoryStore, signingKeysFromFile } from '@facet/engine';
import { loadManifest } from '@facet/manifest';
import pg from 'pg';
import { createPostgresChangeBus, createPostgresStore, fromPgPool, pgPoolListener } from '@facet/store-postgres';
import { oidcOptionsFromEnv, policyFromEnv, storeKindFromEnv } from './config';
import { buildProxy } from './server';
import { createDemoStack, flagdFileWriter } from './demo';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const env = (k: string, d: string) => process.env[k] ?? d;
const manifestText = readFileSync(env('FACET_MANIFEST', join(root, 'config/manifest.billing.yaml')), 'utf8');
const billingUrl = env('BILLING_URL', 'http://127.0.0.1:4200');
const serviceKey = env('BILLING_SERVICE_KEY', 'billing_service_key_local_only');
const allowedOrigins = env('FACET_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5177,http://localhost:5177,http://127.0.0.1:5179,http://localhost:5179').split(',');
const authMode = env('FACET_AUTH', 'demo');
if (authMode !== 'demo' && authMode !== 'oidc') throw new Error('FACET_AUTH must be demo or oidc');

const backend = createRestBackend({ baseUrl: billingUrl, serviceKey, ops: BILLING_REST_OPS });

async function build() {
  if (authMode === 'oidc') {
    const flagFile = process.env.FACET_FLAGD_FILE;
    // A flag file the company maintains, or a flagd service (FLAGD_HOST / FLAGD_PORT, read by the provider).
    const flags = await createOpenFeatureFlags(new FlagdProvider(flagFile === undefined ? { resolverType: 'in-process' } : { resolverType: 'in-process', offlineFlagSourcePath: flagFile }));
    const identity = await createOidcAuth(oidcOptionsFromEnv(process.env));
    const policy = policyFromEnv(process.env);
    const onError = (err: unknown) => process.stderr.write(`cordon: ${err instanceof Error ? err.message : String(err)}\n`);
    // With Postgres, every proxy instance on the database shares one change bus (LISTEN/NOTIFY).
    const pool = storeKindFromEnv(process.env) === 'postgres' ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 }) : undefined;
    const db = pool === undefined ? undefined : fromPgPool(pool);
    const engine = createEngine({
      manifest: loadManifest(manifestText),
      auth: policy === undefined ? identity : withPolicy(identity, policy),
      flags,
      backend,
      keys: await signingKeysFromFile(env('FACET_SIGNING_KEY', join(root, '.facet/signing')), { create: true }),
      store: db === undefined ? createMemoryStore() : await createPostgresStore(db),
      ...(pool === undefined || db === undefined ? {} : { changes: await createPostgresChangeBus(db, pgPoolListener(pool, { onError }), { onError }) }),
      onError,
    });
    const hook = process.env.FACET_CHANGES_HOOK_SECRET;
    return buildProxy({ engine, allowedOrigins, logger: true, ...(hook === undefined ? {} : { changesHookSecret: hook }) });
  }

  const flagFile = env('FACET_FLAGD_FILE', join(root, '.facet/flags.json'));
  const write = flagdFileWriter(flagFile);
  await write(DEMO_FLAGS);
  const flags = await createOpenFeatureFlags(new FlagdProvider({ resolverType: 'in-process', offlineFlagSourcePath: flagFile }));
  const demoBackend = Object.assign(backend, {
    reset: async () => void (await fetch(new URL('/demo/reset', billingUrl), { method: 'POST', headers: { authorization: `Bearer ${serviceKey}`, 'x-tenant-id': 'orbitly' } })),
  });
  const openapiPath = env('FACET_OPENAPI', join(root, 'apps/billing-api/openapi.yaml'));
  const openapiText = existsSync(openapiPath) ? readFileSync(openapiPath, 'utf8') : undefined;
  const { engine, demo } = await createDemoStack({ manifestText, ...(openapiText === undefined ? {} : { openapiText }), backend: demoBackend, flags: { adapter: flags, write } });
  return buildProxy({ engine, ...(env('FACET_DEMO', '1') === '1' ? { demo } : {}), allowedOrigins, logger: true });
}

const app = await build();
await app.listen({ host: env('FACET_HOST', '127.0.0.1'), port: Number(env('FACET_PORT', '4000')) });

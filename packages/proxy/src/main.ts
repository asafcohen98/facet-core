// Runs Cordon's proxy. FACET_AUTH=demo (the default) runs the live demo: the demo company's mocked IdP and
// policy engine, OpenFeature backed by a flagd flag file it writes, and the /demo routes the console uses.
// FACET_AUTH=oidc connects to the company's own IdP, and FACET_POLICY=opa to its policy engine (see
// docs/connect-your-idp.md), and FACET_STORE=postgres keeps the audit log in Postgres: no demo routes, and
// the flag file (or a flagd service) is the company's.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlagdProvider } from '@openfeature/flagd-provider';
import { DEMO_FLAGS, assertIsolated, createOidcAuth, createOpenFeatureFlags, createRestBackend, routeBackends, withPolicy, type AuthAdapter, type FlagsAdapter } from '@facet/adapters';
import { createAdminReads, createEngine, createLatencyBook, createManifestGovernance, createMemoryStore, createWidgetChecks, loadSigningKeys, type WidgetCheckReport, type WidgetChecks, parseSnapshotKey, signingKeysFromFile, withEncryptedSnapshots } from '@facet/engine';
import { checkManifest, loadApiDescription, loadManifest, manifestOps } from '@facet/manifest';
import { parse as parseYaml } from 'yaml';
import pg from 'pg';
import { createPostgresChangeBus, createPostgresStore, fromPgPool, pgPoolListener } from '@facet/store-postgres';
import { auditWebhooksFromEnv, startAuditForwarder } from './audit-webhook';
import { backendFromEnv, otherBackendsFromEnv, capabilitiesFromEnv, limitsFromEnv, tenantRulesFromEnv, oidcOptionsFromEnv, policyFromEnv, servingFromEnv, snapshotsFromEnv, storeKindFromEnv } from './config';
import { createClient, withRedisCapabilities, type RedisCommands } from '@facet/store-redis';
import { buildProxy } from './server';
import { allDemo, assertCompanyMode, providerKindsFromEnv, providersFromEnv } from './providers';
import { createDemoStack, flagdFileWriter } from './demo';
import { healthChecks } from './health';
import { serveConsole } from './console-files';
import { applyStackFile, describeStack, exportStack, parseStack, stackEnv } from './stack';
import { resolveApiSources } from './api-sources';
import { assertRecordAccess, apisFromEnv, recordAccessMode, recordAccessProblems } from './record-access';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// CORDON_STACK: the vendor's whole setup in one file (see stack.ts). It fills in every setting below that the
// environment does not set, so it must run before anything reads one.
const stackPath = applyStackFile(process.env);
// Each API's description, fetched where it is a URL or `auto`, and turned into OpenAPI 3 where it is
// Swagger 2.0 or GraphQL, before anything reads it.
for (const a of await resolveApiSources(process.env)) {
  process.stdout.write(`${JSON.stringify({ level: 30, msg: 'api description', api: a.name, kind: a.kind, operations: a.operations, from: /^https?:/.test(a.source) || a.source === 'auto' ? a.source : 'file' })}\n`);
}
const env = (k: string, d: string) => process.env[k] ?? d;
const serving = () => {
  const s = servingFromEnv(process.env);
  return { trustProxy: s.trustProxy, ...(s.rateLimit === undefined ? {} : { rateLimit: s.rateLimit }) };
};
const manifestText = readFileSync(env('FACET_MANIFEST', join(root, 'config/manifest.billing.yaml')), 'utf8');
const billingUrl = env('BILLING_URL', 'http://127.0.0.1:4200');
const serviceKey = env('BILLING_SERVICE_KEY', 'billing_service_key_local_only');
const allowedOrigins = env('FACET_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5177,http://localhost:5177,http://127.0.0.1:5179,http://localhost:5179').split(',');
const authMode = env('FACET_AUTH', 'demo');
if (authMode !== 'demo' && authMode !== 'oidc') throw new Error('FACET_AUTH must be demo or oidc');
assertCompanyMode(process.env);
// A demo, a preview or a test run never holds production's database or secrets: it refuses to start instead.
assertIsolated(process.env, { demo: allDemo(providerKindsFromEnv(process.env)) && authMode !== 'oidc' });

// CORDON_SIGNING_KEY: the pair this instance signs with; CORDON_SIGNING_ALSO_ACCEPT: public keys it also
// accepts during a rotation (see docs/operations.md).
// On a platform with no lasting disk (serverless containers), the pair comes in as PEM text instead:
// CORDON_SIGNING_PRIVATE_KEY_PEM and CORDON_SIGNING_PUBLIC_KEY_PEM, so every instance signs alike.
const signingKeys = process.env.CORDON_SIGNING_PRIVATE_KEY_PEM !== undefined && process.env.CORDON_SIGNING_PUBLIC_KEY_PEM !== undefined
  ? await loadSigningKeys(process.env.CORDON_SIGNING_PRIVATE_KEY_PEM.replace(/\\n/g, '\n'), process.env.CORDON_SIGNING_PUBLIC_KEY_PEM.replace(/\\n/g, '\n'))
  : await signingKeysFromFile(process.env.CORDON_SIGNING_KEY ?? env('FACET_SIGNING_KEY', join(root, '.facet/signing')), {
    create: process.env.CORDON_SIGNING_KEY === undefined,
    alsoAccept: (process.env.CORDON_SIGNING_ALSO_ACCEPT ?? '').split(',').map((p) => p.trim()).filter(Boolean),
  });

const limits = limitsFromEnv(process.env);
const tenantRules = tenantRulesFromEnv(process.env);
const calledOps = manifestOps(loadManifest(manifestText));
// A read through a service credential reaches every customer's records: the manifest must say which are this
// person's (see record-access.ts), or Cordon does not start.
assertRecordAccess(process.env, loadManifest(manifestText));
// The main API, and the others the manifest calls as `name.operation` (a BFF, third-party services).
const backend = routeBackends(
  createRestBackend(backendFromEnv(process.env, calledOps, undefined, signingKeys)),
  Object.fromEntries(otherBackendsFromEnv(process.env, calledOps, undefined, signingKeys).map((b) => [b.name, createRestBackend(b.options)])),
);

// A flag file the company maintains, or a flagd service (FLAGD_HOST / FLAGD_PORT, read by the provider).
const companyFlagd = () => {
  const flagFile = process.env.FACET_FLAGD_FILE ?? process.env.CORDON_FLAGD_FILE;
  return new FlagdProvider(flagFile === undefined ? { resolverType: 'in-process' } : { resolverType: 'in-process', offlineFlagSourcePath: flagFile });
};

// CORDON_WIDGET_CHECK_FILES: check reports the deployment ships (report.json files CI keeps in the
// repository), recorded at start-up for the console's Widgets page when they are new.
async function importWidgetChecks(checks: WidgetChecks): Promise<void> {
  for (const file of (process.env.CORDON_WIDGET_CHECK_FILES ?? '').split(',').map((f) => f.trim()).filter(Boolean)) {
    const path = resolve(root, file);
    if (!path.startsWith(`${root}/`) || !existsSync(path)) {
      process.stderr.write(`widget check file not found in the deployment: ${file}\n`);
      continue;
    }
    try {
      await checks.importFile(JSON.parse(readFileSync(path, 'utf8')) as WidgetCheckReport, file);
    } catch (e) {
      process.stderr.write(`widget check file ${file} was not recorded: ${String(e).slice(0, 200)}\n`);
    }
  }
}

async function build() {
  const kinds = providerKindsFromEnv(process.env);
  if (!allDemo(kinds) || authMode === 'oidc') {
    // CORDON_*_PROVIDER picks each seam; the older FACET_AUTH=oidc (with FACET_POLICY) still works.
    let auth: AuthAdapter;
    let flags: FlagsAdapter;
    if (!allDemo(kinds)) {
      ({ auth, flags } = await providersFromEnv(process.env, { openFeatureProvider: companyFlagd }));
    } else {
      flags = await createOpenFeatureFlags(companyFlagd());
      const identity = await createOidcAuth(oidcOptionsFromEnv(process.env));
      const policy = policyFromEnv(process.env);
      auth = policy === undefined ? identity : withPolicy(identity, policy);
    }
    const onError = (err: unknown) => process.stderr.write(`cordon: ${err instanceof Error ? err.message : String(err)}\n`);
    // With Postgres, every proxy instance on the database shares one change bus (LISTEN/NOTIFY). LISTEN needs a
    // direct connection, so DATABASE_URL_UNPOOLED (as Neon and others name it) wins over a pooled DATABASE_URL.
    const pool = storeKindFromEnv(process.env) === 'postgres' ? new pg.Pool({ connectionString: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL, max: 10 }) : undefined;
    const db = pool === undefined ? undefined : fromPgPool(pool);
    const base = db === undefined ? createMemoryStore() : await createPostgresStore(db);
    const caps = capabilitiesFromEnv(process.env);
    let store = base;
    if (caps !== 'store') {
      const redis = createClient({ url: caps.redisUrl });
      redis.on('error', onError);
      await redis.connect();
      store = withRedisCapabilities(base, redis as unknown as RedisCommands);
    }
    const snaps = snapshotsFromEnv(process.env);
    if (snaps.keys.length > 0) store = withEncryptedSnapshots(store, snaps.keys.map(parseSnapshotKey));
    if (snaps.retentionDays !== undefined) {
      const days = snaps.retentionDays;
      const purge = () => void store.purgeRenderSnapshots(new Date(Date.now() - days * 86_400_000).toISOString()).catch(onError);
      purge();
      setInterval(purge, 3_600_000).unref();
    }
    const engine = createEngine({
      manifest: loadManifest(manifestText),
      manifestText,
      auth,
      flags,
      backend,
      keys: signingKeys,
      ...(limits === undefined ? {} : { limits }),
      ...(tenantRules === undefined ? {} : { tenantRules }),
      store,
      ...(pool === undefined || db === undefined ? {} : { changes: await createPostgresChangeBus(db, pgPoolListener(pool, { onError }), { onError }) }),
      onError,
    });
    // Manifest changes: proposed and approved by two people holding cordon:manifest.propose / .approve in
    // the IdP's role map (or the policy engine), checked against the backend's OpenAPI when there is one.
    const openapiPath = process.env.FACET_OPENAPI;
    const spec = openapiPath === undefined ? undefined : loadApiDescription(readFileSync(openapiPath, 'utf8')).doc;
    const tenants = (process.env.FACET_TENANTS ?? '').split(',').map((t) => t.trim()).filter(Boolean);
    const governance = createManifestGovernance({
      engine, auth, store, initialText: manifestText, tenants: () => tenants,
      // A change is refused when it leaves record access open (as at start-up), or breaks the backend's contract.
      check: (m) => [
        ...(recordAccessMode(process.env) === 'enforce' ? recordAccessProblems(m, apisFromEnv(process.env)) : []),
        ...(spec === undefined ? [] : checkManifest(m, spec).filter((f) => f.level === 'error').map((f) => `${f.path}: ${f.message}`)),
      ],
    });
    await governance.init();
    const hook = process.env.FACET_CHANGES_HOOK_SECRET;
    const latency = createLatencyBook();
    const e = process.env;
    const identityUrl = e.CORDON_OIDC_JWKS_URL ?? e.FACET_OIDC_JWKS_URI;
    const policyUrl = e.CORDON_OPA_URL ?? e.CORDON_POLICY_WEBHOOK_URL ?? e.FACET_OPA_URL;
    // Each organisation's activity log, sent to its own collector as entries are written.
    const webhooks = auditWebhooksFromEnv(process.env);
    if (webhooks !== undefined) startAuditForwarder({ store, targets: webhooks, onError });
    const adminReads = createAdminReads({
      auth, store, tenants: () => tenants, latency, manifest: () => engine.currentManifest(), manifestHash: () => engine.manifestHash(), keys: signingKeys,
      checks: healthChecks({
        identity: { kind: kinds.identity === 'oidc' || authMode === 'oidc' ? 'OIDC' : 'Demo sign-in', ...(identityUrl === undefined ? {} : { url: identityUrl }) },
        policy: { kind: { demo: 'Roles from the sign-in provider', webhook: 'Policy webhook', opa: 'Open Policy Agent' }[kinds.policy], ...(policyUrl === undefined ? {} : { url: policyUrl }) },
        flags: { kind: { demo: 'OpenFeature (flagd)', openfeature: 'OpenFeature', http: 'HTTP flag service' }[kinds.flags], ...(e.CORDON_FLAGS_HTTP_URL === undefined ? {} : { url: e.CORDON_FLAGS_HTTP_URL }) },
        backendUrl: e.CORDON_BACKEND_URL ?? billingUrl,
        store: { kind: pool === undefined ? 'In memory' : 'Postgres', store }, engine, capabilities: caps === 'store' ? 'store' : 'redis',
      }),
    });
    const widgetChecks = createWidgetChecks({ auth, store });
    await importWidgetChecks(widgetChecks);
    const stack = { view: () => describeStack(process.env, stackPath), file: () => exportStack(process.env) };
    return buildProxy({ engine, governance, adminReads, latency, widgetChecks, stack, ...(spec === undefined ? {} : { apiSpec: spec }), allowedOrigins, logger: true, ...serving(), ...(hook === undefined ? {} : { changesHookSecret: hook }) });
  }

  const flagFile = env('FACET_FLAGD_FILE', join(root, '.facet/flags.json'));
  const write = flagdFileWriter(flagFile);
  await write(DEMO_FLAGS);
  const flags = await createOpenFeatureFlags(new FlagdProvider({ resolverType: 'in-process', offlineFlagSourcePath: flagFile }));
  const demoBackend = Object.assign(backend, {
    reset: async () => void (await fetch(new URL('/demo/reset', billingUrl), { method: 'POST', headers: { authorization: `Bearer ${serviceKey}`, 'x-tenant-id': 'northwind' } })),
  });
  const openapiPath = env('FACET_OPENAPI', join(root, 'apps/billing-api/openapi.yaml'));
  const openapiText = existsSync(openapiPath) ? readFileSync(openapiPath, 'utf8') : undefined;
  const { engine, demo, governance, adminReads, latency, widgetChecks } = await createDemoStack({ manifestText, backendUrl: billingUrl, ...(openapiText === undefined ? {} : { openapiText }), backend: demoBackend, flags: { adapter: flags, write } });
  await importWidgetChecks(widgetChecks);
  // The demo company's setup, shown on the console's Stack page (its secrets stay in this process).
  const demoStackPath = 'config/cordon.demo.yaml';
  const demoText = readFileSync(join(root, demoStackPath), 'utf8');
  const demoEnv = { ...stackEnv(parseStack(demoText), { BILLING_SERVICE_KEY: serviceKey }), ...(process.env.CORDON_MCP_URL === undefined ? {} : { CORDON_MCP_URL: process.env.CORDON_MCP_URL }) };
  const stack = { view: () => describeStack(demoEnv, demoStackPath), file: () => demoText };
  const apiSpec = openapiText === undefined ? undefined : (parseYaml(openapiText, { maxAliasCount: 0 }) as unknown);
  return buildProxy({ engine, governance, adminReads, latency, widgetChecks, stack, ...(apiSpec === undefined ? {} : { apiSpec }), ...(env('FACET_DEMO', '1') === '1' ? { demo } : {}), allowedOrigins, logger: true, ...serving() });
}

const app = await build();
// CORDON_CONSOLE_DIR: serve the built console from the proxy itself, on the same address (one container).
if (process.env.CORDON_CONSOLE_DIR !== undefined) serveConsole(app, process.env.CORDON_CONSOLE_DIR, process.env);
await app.listen({ host: env('FACET_HOST', '127.0.0.1'), port: Number(process.env.FACET_PORT ?? process.env.PORT ?? '4000') });

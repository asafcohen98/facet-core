// What a self-hosted install sends outside the company's network: nothing but what the company's settings
// name. These tests keep it so: the code that runs in an install (proxy, engine, adapters, MCP server,
// OAuth broker, stores, console) holds no address of its own to call, depends on no telemetry or analytics
// SDK, and the pre-flight check lists every destination from the settings alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { outboundDestinations, preflight } from './preflight';

const root = fileURLToPath(new URL('../../..', import.meta.url));

/** The code that runs inside a company's install. The extract CLI and the demo apps run elsewhere. */
const INSTALLED = [
  'packages/proxy/src', 'packages/engine/src', 'packages/adapters/src', 'packages/mcp-apps/src', 'packages/oauth-broker/src',
  'packages/store-postgres/src', 'packages/store-redis/src', 'packages/contract/src', 'packages/manifest/src', 'packages/ui/src',
  'packages/embed/src', 'apps/console/src',
];
const INSTALLED_PACKAGES = [
  'packages/proxy', 'packages/engine', 'packages/adapters', 'packages/mcp-apps', 'packages/oauth-broker', 'packages/store-postgres',
  'packages/store-redis', 'packages/contract', 'packages/manifest', 'packages/ui', 'packages/embed', 'apps/console',
];

/** Hosts that may appear in installed code: placeholders and schema names, never called. */
const ALLOWED_HOSTS = [
  /^localhost$/, /^127\.0\.0\.1$/, /^0\.0\.0\.0$/, /(^|\.)example(\.com|\.org|\.net)?$/, /\.example$/, /\.internal$/, /\.local$/, /\.invalid$/, // reserved names (RFC 2606, 6761)
  /^flagd\.dev$/, // the flag file's $schema name, written into the company's own file, never fetched
  /^www\.w3\.org$/, /^json-schema\.org$/, // namespace and schema names, never fetched
];

/** Telemetry, analytics and error-reporting SDKs: none may be a dependency of installed code. */
const TELEMETRY = /^(@sentry\/|posthog|@segment\/|analytics-node|mixpanel|@amplitude\/|@datadog\/|dd-trace|newrelic|@newrelic\/|@vercel\/analytics|@vercel\/speed-insights|@opentelemetry\/exporter|applicationinsights|@bugsnag\/|bugsnag|rollbar|logrocket|@honeycombio\/|@grafana\/faro|@rudderstack\/|heap-api|@hotjar\/|@fullstory\/)/;

const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  if (statSync(p).isDirectory()) return name === 'node_modules' || name === 'dist' ? [] : files(p);
  return /\.(ts|tsx|mts|css|html)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !/(^|\/)(testing|test-)/.test(name) ? [p] : [];
});

/** Code without comments, so a link in a doc comment is not counted as a call. */
const code = (text: string) => text
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');

describe('a self-hosted install sends nothing outside the settings it is given', () => {
  it('installed code holds no outside address of its own', () => {
    const found: string[] = [];
    for (const dir of INSTALLED) {
      for (const file of files(join(root, dir))) {
        for (const m of code(readFileSync(file, 'utf8')).matchAll(/\b(?:https?|wss?):\/\/([a-zA-Z0-9.-]+)/g)) {
          const host = (m[1] ?? '').toLowerCase().replace(/\.+$/, '');
          if (!ALLOWED_HOSTS.some((h) => h.test(host))) found.push(`${relative(root, file)}: ${host}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('installed code depends on no telemetry, analytics or error-reporting SDK', () => {
    const found: string[] = [];
    for (const pkg of INSTALLED_PACKAGES) {
      const json = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const name of Object.keys(json[field] ?? {})) if (TELEMETRY.test(name)) found.push(`${pkg}: ${name}`);
      }
    }
    // Nor anywhere in the lockfile, so none comes in as a dependency of a dependency.
    for (const m of readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8').matchAll(/^ {2}'?((?:@[^/\s]+\/)?[^@\s':]+)@/gm)) {
      if (TELEMETRY.test(m[1] ?? '')) found.push(`pnpm-lock.yaml: ${m[1] ?? ''}`);
    }
    expect([...new Set(found)]).toEqual([]);
  });

  it('the console page may call only Cordon and the sign-in provider', () => {
    // The CSP the console image writes at start (deploy/console/40-cordon-config.sh) and the proxy-served one.
    const script = readFileSync(join(root, 'deploy/console/40-cordon-config.sh'), 'utf8');
    expect(script).toMatch(/connect-src 'self'/);
    expect(script).toMatch(/default-src 'self'/);
    expect(readFileSync(join(root, 'deploy/console/default.conf'), 'utf8')).toMatch(/include \/tmp\/cordon-csp\.conf/);
  });

  it('the pre-flight check lists every destination, from the settings alone', async () => {
    const env = {
      CORDON_IDENTITY_PROVIDER: 'oidc', CORDON_OIDC_ISSUER: 'https://login.acme.example/', CORDON_OIDC_JWKS_URL: 'https://login.acme.example/keys', CORDON_OIDC_AUDIENCE: 'cordon',
      CORDON_POLICY_PROVIDER: 'opa', CORDON_OPA_URL: 'http://opa.internal:8181', CORDON_FLAG_PROVIDER: 'http', CORDON_FLAGS_HTTP_URL: 'https://flags.internal/cordon',
      CORDON_BACKEND_URL: 'https://api.internal.example', CORDON_BACKEND_TOKEN_URL: 'https://login.acme.example/oauth2/token',
      CORDON_AUDIT_WEBHOOKS: JSON.stringify({ acme: { url: 'https://siem.internal/cordon', secret: 's' } }),
      DATABASE_URL: 'postgres://cordon:pw@postgres:5432/cordon', CORDON_PUBLIC_PROXY_URL: 'https://cordon.acme.example', FACET_ALLOWED_ORIGINS: 'https://console.acme.example',
      FACET_MANIFEST: '/config/manifest.yaml', FACET_TENANTS: 'acme',
    };
    expect(outboundDestinations(env)).toEqual(['api.internal.example', 'flags.internal', 'login.acme.example', 'opa.internal:8181', 'postgres:5432', 'siem.internal']);
    const r = await preflight(env, { fetchImpl: (async () => new Response('{}')) as typeof fetch, readFile: () => '' });
    expect(r.find((x) => x.id === 'outbound')?.detail).toMatch(/^Only the services you set: api\.internal\.example, .*No telemetry/);
  });

  it('the pre-flight check warns about plain http, unencrypted snapshots and keeping them forever', async () => {
    const r = await preflight({ CORDON_PUBLIC_PROXY_URL: 'http://cordon.acme.example', CORDON_OIDC_ISSUER: 'http://localhost:8180/realms/acme' }, { readFile: () => '' });
    expect(r.find((x) => x.id === 'tls')).toMatchObject({ status: 'warn', detail: 'CORDON_PUBLIC_PROXY_URL is plain http.' });
    expect(r.find((x) => x.id === 'snapshots')?.status).toBe('warn');
    expect(r.find((x) => x.id === 'retention')?.status).toBe('warn');
    const set = await preflight({ CORDON_SNAPSHOT_KEYS: 'k', CORDON_SNAPSHOT_RETENTION_DAYS: '30' }, { readFile: () => '' });
    expect(set.find((x) => x.id === 'snapshots')?.status).toBe('ok');
    expect(set.find((x) => x.id === 'retention')).toBeUndefined();
    expect(set.find((x) => x.id === 'tls')).toBeUndefined();
  });
});

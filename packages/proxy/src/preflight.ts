// The pre-flight check a company runs before starting Cordon (and again whenever something changes):
// it reads the same settings the proxy reads, says what is missing in words, and tests each connection.
//   docker compose run --rm check     (or: pnpm --filter @facet/proxy check)
// It never prints a secret, a token or a response body.
import { existsSync, readFileSync } from 'node:fs';
import { checkManifest, loadApiDescription, loadManifest, manifestOps, type Manifest } from '@facet/manifest';
import { signingKeysFromFile } from '@facet/engine';
import { deploymentEnvironment, isolationProblems } from '@facet/adapters';
import { backendFromEnv, otherBackendsFromEnv, storeKindFromEnv } from './config';
import { resolveApiSources } from './api-sources';
import { probe } from './health';
import { apisFromEnv, recordAccessMode, recordAccessProblems } from './record-access';
import { allDemo, providerKindsFromEnv } from './providers';

type Env = Readonly<Record<string, string | undefined>>;

export interface PreflightResult {
  readonly id: string;
  readonly name: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  /** What to change, when the status is not ok. */
  readonly fix?: string;
}

export interface PreflightDeps {
  readonly fetchImpl?: typeof fetch;
  readonly readFile?: (path: string) => string;
  readonly exists?: (path: string) => boolean;
  /** Runs `SELECT 1` against DATABASE_URL. */
  readonly pingDatabase?: (url: string) => Promise<void>;
}

const set = (env: Env, k: string) => (env[k] ?? '').trim() !== '';
const missing = (env: Env, keys: readonly string[]) => keys.filter((k) => !set(env, k));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export async function preflight(envIn: Env, deps: PreflightDeps = {}): Promise<PreflightResult[]> {
  let env: Env = envIn;
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const exists = deps.exists ?? existsSync;
  const out: PreflightResult[] = [];
  const add = (r: PreflightResult) => out.push(r);

  // ---------- mode ----------
  let kinds: ReturnType<typeof providerKindsFromEnv> | undefined;
  try {
    kinds = providerKindsFromEnv(env);
    if (allDemo(kinds) && env.FACET_AUTH !== 'oidc') {
      add({ id: 'mode', name: 'Company mode', status: 'fail', detail: 'Cordon would start as the self-contained demo, with made-up people and flags.', fix: 'Set CORDON_IDENTITY_PROVIDER=oidc, and CORDON_POLICY_PROVIDER and CORDON_FLAG_PROVIDER to your own services.' });
    } else {
      add({ id: 'mode', name: 'Company mode', status: 'ok', detail: `Sign-in ${kinds.identity}, policy ${kinds.policy}, flags ${kinds.flags}.` });
    }
  } catch (e) {
    add({ id: 'mode', name: 'Company mode', status: 'fail', detail: message(e), fix: 'Use one of the values the message lists.' });
  }

  // ---------- environment ----------
  try {
    const demo = kinds !== undefined && allDemo(kinds) && env.FACET_AUTH !== 'oidc';
    const where = deploymentEnvironment(env, { demo });
    const held = isolationProblems(env, { demo });
    add(held.length === 0
      ? { id: 'isolation', name: 'Kept apart from production', status: 'ok', detail: where === 'production' ? 'Runs as production.' : `Runs as ${where}, with no production database or secret.` }
      : { id: 'isolation', name: 'Kept apart from production', status: 'fail', detail: `Runs as ${where} but holds ${held.map((p) => p.name).join(', ')}.`, fix: 'Remove production\'s database and secrets from this environment, or set CORDON_ENVIRONMENT_ISOLATED=1 here if they are its own.' });
  } catch (e) {
    add({ id: 'isolation', name: 'Kept apart from production', status: 'fail', detail: message(e) });
  }

  // ---------- manifest ----------
  const manifestPath = env.FACET_MANIFEST ?? '';
  let manifest: Manifest | undefined;
  if (manifestPath === '') {
    add({ id: 'manifest', name: 'Rules (manifest)', status: 'fail', detail: 'No manifest file is set.', fix: 'Set FACET_MANIFEST to your manifest file. config/manifest.billing.yaml shows the format.' });
  } else {
    try {
      manifest = loadManifest(readFile(manifestPath));
      const actions = Object.values(manifest.widgets).reduce((n, w) => n + Object.keys(w.actions).length, 0);
      add({ id: 'manifest', name: 'Rules (manifest)', status: 'ok', detail: `${String(Object.keys(manifest.widgets).length)} screens and ${String(actions)} actions.` });
    } catch (e) {
      add({ id: 'manifest', name: 'Rules (manifest)', status: 'fail', detail: message(e), fix: `Fix ${manifestPath}; the message names the field.` });
    }
  }

  // ---------- sign-in ----------
  if (kinds?.identity === 'oidc') {
    const need = missing(env, ['CORDON_OIDC_ISSUER', 'CORDON_OIDC_JWKS_URL', 'CORDON_OIDC_AUDIENCE']);
    if (need.length > 0) add({ id: 'identity', name: 'Sign-in provider', status: 'fail', detail: `Missing ${need.join(', ')}.`, fix: 'Copy them from your IdP: its issuer URL, its JWKS URL and the audience it puts in tokens for Cordon.' });
    else add(await jwks(env.CORDON_OIDC_JWKS_URL ?? '', deps.fetchImpl));
    if (!set(env, 'CORDON_OIDC_FIXED_TENANT') && !set(env, 'CORDON_OIDC_TENANT_CLAIM')) {
      add({ id: 'tenant', name: 'Company in the token', status: 'warn', detail: 'Cordon reads the company from the token\'s tid claim.', fix: 'For one company, set CORDON_OIDC_FIXED_TENANT; otherwise set CORDON_OIDC_TENANT_CLAIM to the claim that names it.' });
    }
  }

  // ---------- policy ----------
  if (kinds?.policy === 'opa' || kinds?.policy === 'webhook') {
    const key = kinds.policy === 'opa' ? 'CORDON_OPA_URL' : 'CORDON_POLICY_WEBHOOK_URL';
    if (!set(env, key)) add({ id: 'policy', name: 'Policy engine', status: 'fail', detail: `Missing ${key}.`, fix: `Set ${key} to the address Cordon can reach.` });
    else {
      const url = kinds.policy === 'opa' ? new URL('/health', env[key]).href : env[key] ?? '';
      const r = await probe(url, deps.fetchImpl);
      add({ id: 'policy', name: 'Policy engine', status: r.status === 'ok' ? 'ok' : 'fail', detail: r.detail, ...(r.status === 'ok' ? {} : { fix: `Check that ${key} is right and reachable from Cordon.` }) });
    }
  } else if (kinds !== undefined) {
    add({ id: 'policy', name: 'Policy engine', status: 'warn', detail: 'Permissions come from the roles in the token, mapped inside Cordon.', fix: 'To keep permissions in your own policy engine, set CORDON_POLICY_PROVIDER=opa or webhook.' });
  }

  // ---------- flags ----------
  if (kinds?.flags === 'http') {
    if (!set(env, 'CORDON_FLAGS_HTTP_URL')) add({ id: 'flags', name: 'Feature flags', status: 'fail', detail: 'Missing CORDON_FLAGS_HTTP_URL.', fix: 'Set it to your flag service.' });
    else {
      const r = await probe(env.CORDON_FLAGS_HTTP_URL ?? '', deps.fetchImpl);
      add({ id: 'flags', name: 'Feature flags', status: r.status === 'ok' ? 'ok' : 'fail', detail: r.detail });
    }
  } else if (kinds?.flags === 'openfeature') {
    const file = env.CORDON_FLAGD_FILE ?? env.FACET_FLAGD_FILE;
    if (file !== undefined && file !== '') {
      add(exists(file) ? { id: 'flags', name: 'Feature flags', status: 'ok', detail: `flagd file ${file}.` } : { id: 'flags', name: 'Feature flags', status: 'fail', detail: `The flag file ${file} does not exist.`, fix: 'Mount your flagd file there, or set FLAGD_HOST and FLAGD_PORT for a flagd service.' });
    } else if (set(env, 'FLAGD_HOST')) {
      add({ id: 'flags', name: 'Feature flags', status: 'ok', detail: `flagd at ${env.FLAGD_HOST ?? ''}:${env.FLAGD_PORT ?? '8015'}.` });
    } else {
      add({ id: 'flags', name: 'Feature flags', status: 'fail', detail: 'No flag source is set.', fix: 'Set CORDON_FLAGD_FILE, or FLAGD_HOST and FLAGD_PORT.' });
    }
  }

  // ---------- backend ----------
  if (manifest !== undefined) {
    // Each API's description where the proxy will read it: fetched when it is a URL or auto, converted when Swagger 2.0 or GraphQL.
    const apiEnv: Record<string, string | undefined> = { ...env };
    try {
      const found = await resolveApiSources(apiEnv, { readFile, ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }) });
      if (found.length > 0) add({ id: 'apis', name: 'API descriptions', status: 'ok', detail: found.map((a) => `${a.name === 'main' ? 'Main API' : a.name}: ${a.kind}${a.kind === 'ops' ? ' file' : `, ${String(a.operations)} operations`}`).join(' · ') });
    } catch (e) {
      add({ id: 'apis', name: 'API descriptions', status: 'fail', detail: message(e), fix: 'Point openapi or graphql at a file or URL Cordon can read, or at auto on a running service.' });
    }
    env = apiEnv;
    for (const o of (() => { try { return otherBackendsFromEnv(env, manifestOps(manifest), readFile); } catch (e) { add({ id: 'apis-ops', name: 'Other APIs', status: 'fail', detail: message(e) }); return []; } })()) {
      const r = await probe(o.options.baseUrl, deps.fetchImpl);
      add({ id: `api-${o.name}`, name: `API ${o.name}`, status: r.status === 'ok' ? 'ok' : 'fail', detail: `${String(Object.keys(o.options.ops).length)} operations. ${r.detail}`, ...(r.status === 'ok' ? {} : { fix: `Check the ${o.name} API's url and that Cordon can reach it.` }) });
    }
    try {
      const b = backendFromEnv(env, manifestOps(manifest), readFile);
      const r = await probe(b.baseUrl, deps.fetchImpl);
      add({ id: 'backend', name: 'Company backend', status: r.status === 'ok' ? 'ok' : 'fail', detail: `${String(Object.keys(b.ops).length)} operations mapped. ${r.detail}`, ...(r.status === 'ok' ? {} : { fix: 'Check CORDON_BACKEND_URL and that Cordon can reach it.' }) });
    } catch (e) {
      add({ id: 'backend', name: 'Company backend', status: 'fail', detail: message(e), fix: 'Set CORDON_BACKEND_URL and CORDON_BACKEND_OPENAPI (or CORDON_BACKEND_OPS) so every operation the manifest calls is mapped.' });
    }
    try {
      const problems = recordAccessProblems(manifest, apisFromEnv(env));
      const warnOnly = recordAccessMode(env) === 'warn';
      add(problems.length === 0
        ? { id: 'record-access', name: 'Whose records each person reaches', status: 'ok', detail: 'Every read through a service credential says which records are the person\'s, or the API checks the person itself.' }
        : { id: 'record-access', name: 'Whose records each person reaches', status: warnOnly ? 'warn' : 'fail', detail: problems.slice(0, 3).join(' · '), fix: 'Add access to each widget the message names (see docs/record-access.md). Until then Cordon refuses to start, unless CORDON_RECORD_ACCESS=warn.' });
    } catch (e) {
      add({ id: 'record-access', name: 'Whose records each person reaches', status: 'fail', detail: message(e) });
    }
    const spec = env.FACET_OPENAPI ?? env.CORDON_BACKEND_OPENAPI;
    if (spec !== undefined && spec !== '') {
      try {
        const errors = checkManifest(manifest, loadApiDescription(readFile(spec)).doc).filter((f) => f.level === 'error');
        add(errors.length === 0
          ? { id: 'contract', name: 'Rules match the backend', status: 'ok', detail: 'Every field and operation the manifest uses is in the API descriptions.' }
          : { id: 'contract', name: 'Rules match the backend', status: 'fail', detail: errors.slice(0, 3).map((f) => `${f.path}: ${f.message}`).join(' · '), fix: 'Map or withhold each field the message names, in the manifest.' });
      } catch (e) {
        add({ id: 'contract', name: 'Rules match the backend', status: 'fail', detail: message(e) });
      }
    }
  }

  // ---------- storage ----------
  if (storeKindFromEnv(env) === 'postgres') {
    if (!set(env, 'DATABASE_URL')) add({ id: 'store', name: 'Activity log store', status: 'fail', detail: 'Missing DATABASE_URL.', fix: 'Set DATABASE_URL to your Postgres.' });
    else if (deps.pingDatabase !== undefined) {
      try {
        await deps.pingDatabase(env.DATABASE_URL ?? '');
        add({ id: 'store', name: 'Activity log store', status: 'ok', detail: 'Postgres answers.' });
      } catch (e) {
        add({ id: 'store', name: 'Activity log store', status: 'fail', detail: `Postgres did not answer: ${message(e)}`, fix: 'Check DATABASE_URL and that the database is up.' });
      }
    }
  } else {
    add({ id: 'store', name: 'Activity log store', status: 'warn', detail: 'Kept in memory: the log is lost when Cordon restarts.', fix: 'Set FACET_STORE=postgres and DATABASE_URL.' });
  }

  // ---------- signing key ----------
  if (set(env, 'CORDON_SIGNING_KEY')) {
    try {
      await signingKeysFromFile(env.CORDON_SIGNING_KEY ?? '', { create: false });
      add({ id: 'keys', name: 'Signing key', status: 'ok', detail: 'The key pair loads.' });
    } catch (e) {
      add({ id: 'keys', name: 'Signing key', status: 'fail', detail: message(e), fix: 'Mount signing.pem and signing.pub.pem where CORDON_SIGNING_KEY points (see docs/operations.md).' });
    }
  } else {
    add({ id: 'keys', name: 'Signing key', status: 'warn', detail: 'Cordon creates a key on first start.', fix: 'Keep /app/.facet on a volume, or set CORDON_SIGNING_KEY to your own key pair, so restarts keep the same key.' });
  }

  // ---------- data at rest ----------
  if (!set(env, 'CORDON_SNAPSHOT_KEYS')) {
    add({ id: 'snapshots', name: 'What people saw, at rest', status: 'warn', detail: 'The screens people saw are kept in the database unencrypted.', fix: 'Set CORDON_SNAPSHOT_KEYS to a key made with `openssl rand -base64 32` (AES-256-GCM).' });
  } else {
    add({ id: 'snapshots', name: 'What people saw, at rest', status: 'ok', detail: 'Encrypted (AES-256-GCM).' });
  }
  if (!set(env, 'CORDON_SNAPSHOT_RETENTION_DAYS')) {
    add({ id: 'retention', name: 'How long screens are kept', status: 'warn', detail: 'The screens people saw are kept until you delete them.', fix: 'Set CORDON_SNAPSHOT_RETENTION_DAYS, e.g. 30. The log and its hashes stay; only the screens go.' });
  }

  // ---------- network ----------
  const plain = ['CORDON_PUBLIC_PROXY_URL', 'CORDON_PUBLIC_URL', 'CORDON_OIDC_ISSUER', 'CORDON_OIDC_JWKS_URL'].filter((k) => {
    const u = parseUrl(env[k]);
    return u?.protocol === 'http:' && !LOCAL.test(u.hostname);
  });
  if (plain.length > 0) add({ id: 'tls', name: 'Encryption in transit', status: 'warn', detail: `${plain.join(', ')} ${plain.length === 1 ? 'is' : 'are'} plain http.`, fix: 'Put TLS in front (your load balancer or reverse proxy) and use the https address.' });
  const dests = outboundDestinations(env);
  add({ id: 'outbound', name: 'Where Cordon connects', status: 'ok', detail: dests.length === 0 ? 'Nowhere outside this machine.' : `Only the services you set: ${dests.join(', ')}. No telemetry, no update checks, nothing to the vendor.` });

  // ---------- console ----------
  if (!set(env, 'FACET_ALLOWED_ORIGINS')) {
    add({ id: 'origins', name: 'Console address', status: 'warn', detail: 'Only local addresses may call the proxy from a browser.', fix: 'Set FACET_ALLOWED_ORIGINS to the console\'s address, e.g. https://cordon.example.com.' });
  } else {
    add({ id: 'origins', name: 'Console address', status: 'ok', detail: `Browsers may call from ${env.FACET_ALLOWED_ORIGINS ?? ''}.` });
  }
  return out;
}

async function jwks(url: string, fetchImpl: typeof fetch = fetch): Promise<PreflightResult> {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(2500) });
    const body = (await res.json().catch(() => undefined)) as { keys?: unknown } | undefined;
    const n = Array.isArray(body?.keys) ? body.keys.length : 0;
    return n > 0
      ? { id: 'identity', name: 'Sign-in provider', status: 'ok', detail: `Its signing keys load (${String(n)}).` }
      : { id: 'identity', name: 'Sign-in provider', status: 'fail', detail: `${new URL(url).host} answered without signing keys.`, fix: 'CORDON_OIDC_JWKS_URL should be the IdP\'s jwks_uri.' };
  } catch {
    return { id: 'identity', name: 'Sign-in provider', status: 'fail', detail: 'The JWKS URL did not answer.', fix: 'Check CORDON_OIDC_JWKS_URL and that Cordon can reach the IdP.' };
  }
}

/** One line per check, for a terminal. */
export function formatPreflight(results: readonly PreflightResult[]): string {
  const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
  const lines = results.map((r) => `${mark[r.status]}  ${r.name}: ${r.detail}${r.fix === undefined || r.status === 'ok' ? '' : `\n        → ${r.fix}`}`);
  const fails = results.filter((r) => r.status === 'fail').length;
  const warns = results.filter((r) => r.status === 'warn').length;
  lines.push('', fails === 0 ? `Ready to start${warns === 0 ? '.' : `, with ${String(warns)} warning${warns === 1 ? '' : 's'}.`}` : `${String(fails)} problem${fails === 1 ? '' : 's'} to fix before Cordon can start.`);
  return lines.join('\n');
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const parseUrl = (v: string | undefined): URL | undefined => {
  if (v === undefined || v.trim() === '') return undefined;
  try {
    return new URL(v.trim());
  } catch {
    return undefined;
  }
};

// Settings that name an address but are not called by the proxy: where people reach Cordon, and the
// console's origin (the browser calls those, not Cordon).
const NOT_CALLED = new Set(['CORDON_PUBLIC_PROXY_URL', 'CORDON_PUBLIC_URL', 'FACET_ALLOWED_ORIGINS', 'CORDON_MCP_ALLOWED_ORIGINS', 'CORDON_OIDC_ISSUER']);

/**
 * Every host the proxy can call with these settings. Cordon's code has no address of its own to call (a
 * test in egress.test.ts keeps it so), so this list, from the settings alone, is the whole of its traffic.
 */
export function outboundDestinations(env: Env): string[] {
  const hosts = new Set<string>();
  const addUrl = (v: unknown) => {
    if (typeof v !== 'string') return;
    const u = parseUrl(v);
    if (u !== undefined && /^(https?|postgres(ql)?|rediss?):$/.test(u.protocol) && u.hostname !== '') hosts.add(u.port === '' ? u.hostname : `${u.hostname}:${u.port}`);
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || NOT_CALLED.has(k)) continue;
    if (!/^(CORDON_|FACET_|DATABASE_URL|REDIS_URL)/.test(k)) continue;
    if (k === 'CORDON_AUDIT_WEBHOOKS' || k.startsWith('CORDON_APIS')) {
      // JSON settings: every url inside.
      try {
        JSON.stringify(JSON.parse(v), (_key, val: unknown) => { addUrl(val); return val; });
      } catch { /* the proxy reports a bad setting itself */ }
      continue;
    }
    addUrl(v);
  }
  if (set(env, 'FLAGD_HOST')) hosts.add(`${env.FLAGD_HOST ?? ''}:${env.FLAGD_PORT ?? '8015'}`);
  return [...hosts].sort();
}

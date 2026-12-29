// Where a Cordon process runs, and whether it holds anything that belongs to production. A demo, a preview of
// a branch or a test run must not reach the production database or hold production secrets: code that is not
// yet reviewed runs there (a dependency bump, a branch), and whatever it can read, it can leak.
//
// The environment comes from CORDON_ENVIRONMENT (production, staging, preview, development, test, demo), or
// from the platform's own setting (Vercel's VERCEL_ENV). A Cordon running the self-contained demo (made-up
// people and flags) is a demo, whatever it says. Unset everywhere: production, the company's own install.
//
// Outside production a process refuses to start when it holds
//   - a database or cache address (DATABASE_URL, POSTGRES_URL, PGHOST, REDIS_URL…) on another machine. One on
//     this machine or a container next to it (localhost, a compose service name) is the environment's own;
//   - a production secret: a signing key, a client secret, a webhook secret, an API token or key.
// unless CORDON_ENVIRONMENT_ISOLATED=1 is set there, stating that its database and secrets are its own (a
// database branch per preview, a staging key). Set it in that environment's own settings, never in production's.
// It reads names and addresses only, and never prints a value.

type Env = Readonly<Record<string, string | undefined>>;

export type DeploymentEnvironment = 'production' | 'staging' | 'preview' | 'development' | 'test' | 'demo';
const KINDS: readonly DeploymentEnvironment[] = ['production', 'staging', 'preview', 'development', 'test', 'demo'];

export function deploymentEnvironment(env: Env, opts: { readonly demo?: boolean } = {}): DeploymentEnvironment {
  const own = env.CORDON_ENVIRONMENT?.trim().toLowerCase();
  if (own !== undefined && own !== '' && !(KINDS as readonly string[]).includes(own)) throw new Error(`CORDON_ENVIRONMENT must be one of ${KINDS.join(', ')}`);
  if (opts.demo === true && (own === undefined || own === '' || own === 'production')) return 'demo';
  if (own !== undefined && own !== '') return own as DeploymentEnvironment;
  const vercel = env.VERCEL_ENV?.trim().toLowerCase();
  if (vercel === 'preview' || vercel === 'development') return vercel;
  return 'production';
}

/** Settings that hold an address of a database or a cache. */
const DATA_URL = /^(DATABASE_URL(_UNPOOLED)?|POSTGRES_(URL|PRISMA_URL|URL_NON_POOLING|URL_NO_SSL)|REDIS_URL|KV_URL|MONGODB_URI)$/;
const DATA_HOST = /^(PGHOST(_UNPOOLED)?|POSTGRES_HOST)$/;
/** Settings that hold a secret: Cordon's own, and the platform integrations' tokens and passwords. */
const SECRET = /(PRIVATE_KEY(_PEM)?|_SECRET|SECRET_ACCESS_KEY|_TOKEN|_PASSWORD|^PGPASSWORD|_API_KEY|SERVICE_KEY|SNAPSHOT_KEYS)$/;
/** Whose secrets: Cordon's own and its demo company's, and the database integrations'. A developer's own
 * credentials in their shell (GH_TOKEN, NPM_TOKEN, AWS_*) are theirs, not production's; a hosting project's
 * settings are checked by name and scope instead (sharedWithProduction). */
const SECRET_OWNER = /^(CORDON_|FACET_|ACME_|BILLING_|NEON_|POSTGRES_|PG|KV_|REDIS_|DATABASE_)/;
/** Settings with a secret-looking name that are public by design. */
const NOT_SECRET = new Set(['CORDON_SIGNING_PUBLIC_KEY_PEM', 'CORDON_BROKER_SIGNING_PUBLIC_KEY_PEM']);
/** Local secrets the demo and tests make up for themselves (never production's). */
const DEMO_DEFAULTS = new Set(['billing_service_key_local_only']);

/** A host on this machine, or a container beside it (a name with no dot: `postgres`, `redis`). */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h.startsWith('127.') || h.endsWith('.localhost') || h === 'host.docker.internal' || (/^[a-z0-9-]+$/.test(h) && h !== '');
}

const hostOf = (value: string): string | undefined => {
  try {
    const u = new URL(value);
    return u.hostname === '' ? undefined : u.hostname;
  } catch {
    // `host=... dbname=...` connection strings
    return /(?:^|\s)host=([^\s]+)/.exec(value)?.[1];
  }
};

export interface IsolationProblem {
  readonly name: string;
  readonly why: 'remote-data' | 'secret';
}

/** What this environment holds that belongs to production, by name only. Empty in production. */
export function isolationProblems(env: Env, opts: { readonly demo?: boolean } = {}): IsolationProblem[] {
  if (deploymentEnvironment(env, opts) === 'production' || env.CORDON_ENVIRONMENT_ISOLATED === '1') return [];
  const out: IsolationProblem[] = [];
  for (const [name, raw] of Object.entries(env)) {
    const value = raw?.trim() ?? '';
    if (value === '') continue;
    if (DATA_URL.test(name) || DATA_HOST.test(name)) {
      const host = DATA_HOST.test(name) ? value : hostOf(value);
      // A value that names no host can't be told apart from a remote one.
      if (host === undefined || !isLocalHost(host)) out.push({ name, why: 'remote-data' });
      continue;
    }
    if (SECRET.test(name) && SECRET_OWNER.test(name) && !NOT_SECRET.has(name) && !DEMO_DEFAULTS.has(value)) out.push({ name, why: 'secret' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** At start-up: throws when a non-production environment holds production's database or secrets. */
export function assertIsolated(env: Env, opts: { readonly demo?: boolean; readonly service?: string } = {}): void {
  const problems = isolationProblems(env, opts);
  if (problems.length === 0) return;
  const data = problems.filter((p) => p.why === 'remote-data').map((p) => p.name);
  const secrets = problems.filter((p) => p.why === 'secret').map((p) => p.name);
  throw new Error([
    `${opts.service ?? 'Cordon'} runs as ${deploymentEnvironment(env, opts)} and will not start with settings that belong to production.`,
    ...(data.length === 0 ? [] : [`A database or cache on another machine: ${data.join(', ')}.`]),
    ...(secrets.length === 0 ? [] : [`Secrets: ${secrets.join(', ')}.`]),
    'Remove them from this environment (on Vercel: limit them to Production), or, if this environment\'s database and secrets are its own, set CORDON_ENVIRONMENT_ISOLATED=1 in its settings only.',
  ].join(' '));
}

/** One setting of a hosting platform's project, as its API lists it: never its value. */
export interface PlatformSetting {
  readonly key: string;
  /** Where it applies: production, preview, development. */
  readonly target: readonly string[];
  /** plain, encrypted, secret, sensitive, system. */
  readonly type: string;
}

/** Secrets and database settings a project shares between production and a preview or development environment. */
export function sharedWithProduction(settings: readonly PlatformSetting[]): string[] {
  const out = new Set<string>();
  for (const s of settings) {
    if (!s.target.includes('production') || !s.target.some((t) => t !== 'production')) continue;
    const sensitive = s.type !== 'plain' && s.type !== 'system';
    if (sensitive || DATA_URL.test(s.key) || DATA_HOST.test(s.key) || (SECRET.test(s.key) && !NOT_SECRET.has(s.key))) out.add(s.key);
  }
  return [...out].sort();
}

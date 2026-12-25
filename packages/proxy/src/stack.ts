// The vendor's whole setup in one file (cordon.yaml): its frontend, API, sign-in, policy, flags, store,
// the AI hosts its customers use and where the activity log goes. Cordon reads it at start-up
// (CORDON_STACK=path) and turns it into the environment settings the rest of the proxy already reads; a
// setting in the real environment still wins, so a deployment can override one line. Secrets never sit in
// the file: a secret field holds a ${ENV_VAR} reference, read from the environment at start-up.
// describeStack() is what the console's Stack page shows: the setup as one picture, without secrets.
import { readFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

type Env = Readonly<Record<string, string | undefined>>;

const REF = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;
const secret = z.string().regex(REF, 'a secret goes in as an ${ENV_VAR} reference, never as its value');
const url = z.url();

/** Where an API's description comes from: a file in the repository, its URL, or `auto` (ask the running service). */
const source = z.string().min(1).max(2000);
const oneSource = (a: { openapi?: string | undefined; graphql?: string | undefined; ops?: string | undefined }) => [a.openapi, a.graphql, a.ops].filter((x) => x !== undefined).length <= 1;
const apiAuth = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cordon-jwt'), audience: z.string().min(1) }).strict(),
  /** `header`: the API's own header for its key (`x-api-key`); without it, `Authorization: Bearer`. */
  z.object({ kind: z.literal('service-key'), key: secret, header: z.string().max(64).optional() }).strict(),
  z.object({ kind: z.literal('client-credentials'), tokenUrl: url, clientId: z.string().min(1), clientSecret: secret, scope: z.string().optional(), audience: z.string().optional() }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);

export const FRAMEWORKS = ['react', 'vue', 'svelte', 'angular'] as const;
export const AGENT_HOSTS = ['claude', 'chatgpt', 'copilot', 'cursor'] as const;

export const StackFile = z.object({
  version: z.literal(1),
  /** The vendor's product, as its customers know it. */
  product: z.string().min(1).max(120),
  /** Where browsers and agents reach this Cordon. */
  publicUrl: url.optional(),
  /** The vendor's app(s) whose widgets Cordon lifts into agents (widget:extract). */
  frontend: z.array(z.object({
    name: z.string().min(1).max(80),
    framework: z.enum(FRAMEWORKS),
    /** The app's folder in the vendor's repository. */
    app: z.string().min(1).max(200),
    main: z.string().max(200).optional(),
  }).strict()).max(20).default([]),
  /**
   * The vendor's API: where it runs, what it offers and how Cordon calls it. What it offers comes from one of
   * `openapi` (an OpenAPI 3 or Swagger 2.0 file, its URL, or `auto` to ask the running service), `graphql`
   * (a schema file, its URL, or `auto` to introspect `url`, the GraphQL endpoint) or `ops` (a YAML ops file).
   */
  api: z.object({
    url,
    openapi: source.optional(),
    graphql: source.optional(),
    ops: z.string().max(300).optional(),
    auth: apiAuth,
    tenantHeader: z.string().max(80).optional(),
    userHeader: z.string().max(80).optional(),
  }).strict().refine(oneSource, { message: 'give one of openapi, graphql or ops' }),
  /**
   * The other APIs the vendor's app calls and Cordon calls too: a BFF, third-party services. The manifest names
   * their operations `name.operationId`. `identity: true` sends them who asks (tenant and user headers);
   * off by default, so a third party learns nothing about the vendor's customers.
   */
  apis: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lowercase letters, digits and "_"'),
    url,
    openapi: source.optional(),
    graphql: source.optional(),
    ops: z.string().max(300).optional(),
    auth: apiAuth,
    identity: z.boolean().default(false),
    tenantHeader: z.string().max(80).optional(),
    userHeader: z.string().max(80).optional(),
  }).strict().refine((a) => oneSource(a) && [a.openapi, a.graphql, a.ops].some((x) => x !== undefined), { message: 'give one of openapi, graphql or ops' })).max(20).default([]),
  /** The rules file: what each widget shows and each action needs. */
  manifest: z.string().max(300).optional(),
  /** How the vendor's customers sign in. */
  signIn: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('demo') }).strict(),
    z.object({
      kind: z.literal('oidc'), issuer: url, jwksUrl: url, audience: z.string().min(1),
      tenantClaim: z.string().optional(), rolesClaim: z.string().optional(), emailClaim: z.string().optional(), userClaim: z.string().optional(), fixedTenant: z.string().optional(),
    }).strict(),
  ]).default({ kind: 'demo' }),
  policy: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('demo') }).strict(),
    z.object({ kind: z.literal('webhook'), url, secret: secret.optional() }).strict(),
    z.object({ kind: z.literal('opa'), url, policyPath: z.string().optional(), token: secret.optional() }).strict(),
  ]).default({ kind: 'demo' }),
  flags: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('demo') }).strict(),
    z.object({ kind: z.literal('openfeature'), file: z.string().optional() }).strict(),
    z.object({ kind: z.literal('http'), url, token: secret.optional(), hmacSecret: secret.optional() }).strict(),
  ]).default({ kind: 'demo' }),
  store: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('memory') }).strict(),
    z.object({ kind: z.literal('postgres'), url: secret }).strict(),
  ]).default({ kind: 'memory' }),
  /** The AI hosts the vendor's customers use, and where they reach Cordon's MCP server. */
  agents: z.object({ mcpUrl: url.optional(), hosts: z.array(z.enum(AGENT_HOSTS)).max(AGENT_HOSTS.length).default([]) }).strict().default({ hosts: [] }),
  /** The activity log: how long "what they saw" is kept, its encryption, and each customer's collector. */
  audit: z.object({
    retentionDays: z.number().int().min(1).optional(),
    encryptionKeys: secret.optional(),
    webhooks: z.record(z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/), z.object({ url, secret }).strict()).optional(),
  }).strict().default({}),
  /** The vendor's customers (Cordon tenants) the console lists. */
  tenants: z.array(z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/)).max(1000).default([]),
}).strict();
export type StackFile = z.infer<typeof StackFile>;

/** Reads and checks a stack file, with every problem named by its path. */
export function parseStack(text: string): StackFile {
  const raw: unknown = parseYaml(text, { maxAliasCount: 0 });
  const r = StackFile.safeParse(raw);
  if (!r.success) throw new Error(`cordon.yaml: ${r.error.issues.map((i) => `${i.path.join('.') || '(top)'}: ${i.message}`).join('; ')}`);
  return r.data;
}

/** A ${ENV_VAR} reference's value, read from the environment. */
function resolveSecret(ref: string, env: Env, where: string): string {
  const name = REF.exec(ref)?.[1] ?? '';
  const v = env[name];
  if (v === undefined || v === '') throw new Error(`cordon.yaml ${where}: ${name} is not set in the environment`);
  return v;
}

/** The environment settings a stack file stands for (the proxy reads these). */
export function stackEnv(s: StackFile, env: Env = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (k: string, v: string | number | undefined) => {
    if (v !== undefined) out[k] = String(v);
  };
  const sec = (ref: string | undefined, where: string) => (ref === undefined ? undefined : resolveSecret(ref, env, where));
  put('CORDON_PRODUCT', s.product);
  put('CORDON_PUBLIC_URL', s.publicUrl);
  if (s.frontend.length > 0) put('CORDON_FRONTEND', JSON.stringify(s.frontend));
  put('CORDON_BACKEND_URL', s.api.url);
  put('CORDON_BACKEND_OPENAPI', s.api.openapi);
  put('CORDON_BACKEND_GRAPHQL', s.api.graphql);
  put('FACET_OPENAPI', s.api.openapi);
  put('CORDON_BACKEND_OPS', s.api.ops);
  if (s.apis.length > 0) {
    const authOf = (a: StackFile['apis'][number], i: number) => {
      const x = a.auth;
      return x.kind === 'service-key' ? { ...x, key: resolveSecret(x.key, env, `apis.${String(i)}.auth.key`) }
        : x.kind === 'client-credentials' ? { ...x, clientSecret: resolveSecret(x.clientSecret, env, `apis.${String(i)}.auth.clientSecret`) }
        : x;
    };
    put('CORDON_APIS', JSON.stringify(s.apis.map((a, i) => ({ ...a, auth: authOf(a, i) }))));
    // As the file wrote them (secrets as references), for the Stack page and the file it exports.
    put('CORDON_APIS_DECLARED', JSON.stringify(s.apis));
  }
  put('CORDON_BACKEND_TENANT_HEADER', s.api.tenantHeader);
  put('CORDON_BACKEND_USER_HEADER', s.api.userHeader);
  const a = s.api.auth;
  put('CORDON_BACKEND_AUTH', a.kind);
  if (a.kind === 'cordon-jwt') put('CORDON_BACKEND_AUDIENCE', a.audience);
  if (a.kind === 'service-key') {
    put('CORDON_BACKEND_SERVICE_KEY', sec(a.key, 'api.auth.key'));
    put('CORDON_BACKEND_KEY_HEADER', a.header);
  }
  if (a.kind === 'client-credentials') {
    put('CORDON_BACKEND_TOKEN_URL', a.tokenUrl);
    put('CORDON_BACKEND_CLIENT_ID', a.clientId);
    put('CORDON_BACKEND_CLIENT_SECRET', sec(a.clientSecret, 'api.auth.clientSecret'));
    put('CORDON_BACKEND_SCOPE', a.scope);
    put('CORDON_BACKEND_AUDIENCE', a.audience);
  }
  put('FACET_MANIFEST', s.manifest);
  put('CORDON_IDENTITY_PROVIDER', s.signIn.kind);
  if (s.signIn.kind === 'oidc') {
    const o = s.signIn;
    put('CORDON_OIDC_ISSUER', o.issuer);
    put('CORDON_OIDC_JWKS_URL', o.jwksUrl);
    put('CORDON_OIDC_AUDIENCE', o.audience);
    put('CORDON_OIDC_TENANT_CLAIM', o.tenantClaim);
    put('CORDON_OIDC_ROLES_CLAIM', o.rolesClaim);
    put('CORDON_OIDC_EMAIL_CLAIM', o.emailClaim);
    put('CORDON_OIDC_USER_CLAIM', o.userClaim);
    put('CORDON_OIDC_FIXED_TENANT', o.fixedTenant);
  }
  put('CORDON_POLICY_PROVIDER', s.policy.kind);
  if (s.policy.kind === 'webhook') {
    put('CORDON_POLICY_WEBHOOK_URL', s.policy.url);
    put('CORDON_POLICY_WEBHOOK_SECRET', sec(s.policy.secret, 'policy.secret'));
  }
  if (s.policy.kind === 'opa') {
    put('CORDON_OPA_URL', s.policy.url);
    put('CORDON_OPA_POLICY_PATH', s.policy.policyPath);
    put('CORDON_OPA_TOKEN', sec(s.policy.token, 'policy.token'));
  }
  put('CORDON_FLAG_PROVIDER', s.flags.kind);
  if (s.flags.kind === 'openfeature') put('CORDON_FLAGD_FILE', s.flags.file);
  if (s.flags.kind === 'http') {
    put('CORDON_FLAGS_HTTP_URL', s.flags.url);
    put('CORDON_FLAGS_HTTP_TOKEN', sec(s.flags.token, 'flags.token'));
    put('CORDON_FLAGS_HTTP_HMAC_SECRET', sec(s.flags.hmacSecret, 'flags.hmacSecret'));
  }
  put('FACET_STORE', s.store.kind);
  if (s.store.kind === 'postgres') put('DATABASE_URL', sec(s.store.url, 'store.url'));
  put('CORDON_MCP_URL', s.agents.mcpUrl);
  if (s.agents.hosts.length > 0) put('CORDON_AGENT_HOSTS', s.agents.hosts.join(','));
  put('CORDON_SNAPSHOT_RETENTION_DAYS', s.audit.retentionDays);
  put('CORDON_SNAPSHOT_KEYS', sec(s.audit.encryptionKeys, 'audit.encryptionKeys'));
  if (s.audit.webhooks !== undefined) {
    put('CORDON_AUDIT_WEBHOOKS', JSON.stringify(Object.fromEntries(Object.entries(s.audit.webhooks).map(([t, w]) => [t, { url: w.url, secret: resolveSecret(w.secret, env, `audit.webhooks.${t}.secret`) }]))));
  }
  if (s.tenants.length > 0) put('FACET_TENANTS', s.tenants.join(','));
  return out;
}

/**
 * CORDON_STACK=path: reads the stack file and fills in every setting the environment does not already
 * have (the environment wins). Returns the file's path, or undefined when there is none.
 */
export function applyStackFile(env: Record<string, string | undefined>, readFile: (p: string) => string = (p) => readFileSync(p, 'utf8')): string | undefined {
  const path = env.CORDON_STACK?.trim();
  if (path === undefined || path === '') return undefined;
  for (const [k, v] of Object.entries(stackEnv(parseStack(readFile(path)), env))) env[k] ??= v;
  return path;
}

// ---------- what the console shows ----------

export interface StackPart {
  readonly id: 'frontend' | 'api' | 'signIn' | 'policy' | 'flags' | 'store' | 'agents' | 'audit';
  readonly name: string;
  /** What is set up, in a few words (no secrets). */
  readonly kind: string;
  /** The facts an admin checks, as label → value (addresses and names only). */
  readonly facts: Readonly<Record<string, string>>;
}

export interface StackView {
  readonly product: string;
  /** Where the setup comes from: the stack file, or environment settings only. */
  readonly source: { readonly kind: 'file'; readonly path: string } | { readonly kind: 'environment' };
  readonly parts: readonly StackPart[];
  readonly frontend: readonly { readonly name: string; readonly framework: (typeof FRAMEWORKS)[number]; readonly app: string; readonly main?: string }[];
  readonly agents: { readonly mcpUrl?: string; readonly hosts: readonly (typeof AGENT_HOSTS)[number][] };
  /** What the console needs to write a widget's extract command. */
  readonly api: { readonly url: string; readonly openapi?: string; readonly manifest?: string };
  readonly publicUrl?: string;
  /** The customers whose activity log is also sent to their own collector. */
  readonly collectors: readonly string[];
  readonly tenants: readonly string[];
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const facts = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ''));
const isFramework = (v: unknown): v is (typeof FRAMEWORKS)[number] => (FRAMEWORKS as readonly unknown[]).includes(v);
const isHost = (v: string): v is (typeof AGENT_HOSTS)[number] => (AGENT_HOSTS as readonly string[]).includes(v);

function frontendOf(env: Env): StackView['frontend'] {
  const text = env.CORDON_FRONTEND?.trim();
  if (text === undefined || text === '') return [];
  try {
    const raw = JSON.parse(text) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((f: Record<string, unknown>) => (typeof f.name === 'string' && isFramework(f.framework) && typeof f.app === 'string'
      ? [{ name: f.name, framework: f.framework, app: f.app, ...(typeof f.main === 'string' ? { main: f.main } : {}) }] : []));
  } catch {
    return [];
  }
}

const apiStyle = (env: Env) => (env.CORDON_BACKEND_GRAPHQL !== undefined || env.CORDON_BACKEND_SPEC_KIND === 'graphql' ? 'GraphQL' : 'REST');

/** The other APIs as the stack file declared them (secrets still as references). */
function declaredApis(env: Env): StackFile['apis'] {
  const text = env.CORDON_APIS_DECLARED?.trim();
  if (text === undefined || text === '') return [];
  try {
    const r = StackFile.shape.apis.safeParse(JSON.parse(text));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

/** The setup as the console shows it, read from the effective environment (after the stack file). */
export function describeStack(env: Env, stackPath?: string): StackView {
  const identity = env.CORDON_IDENTITY_PROVIDER ?? (env.FACET_AUTH === 'oidc' ? 'oidc' : 'demo');
  const policy = env.CORDON_POLICY_PROVIDER ?? (env.FACET_POLICY !== undefined && env.FACET_POLICY !== 'none' ? env.FACET_POLICY : 'demo');
  const flags = env.CORDON_FLAG_PROVIDER ?? 'demo';
  const frontend = frontendOf(env);
  const hosts = list(env.CORDON_AGENT_HOSTS).filter(isHost);
  const webhooks = (() => {
    try {
      return Object.keys(JSON.parse(env.CORDON_AUDIT_WEBHOOKS ?? '{}') as object);
    } catch {
      return [];
    }
  })();
  const parts: StackPart[] = [
    {
      id: 'frontend', name: 'Your app', kind: frontend.length === 0 ? 'Not described yet' : [...new Set(frontend.map((f) => f.framework))].map((f) => f[0]?.toUpperCase() + f.slice(1)).join(', '),
      facts: Object.fromEntries(frontend.map((f) => [f.name, f.app])),
    },
    {
      id: 'api', name: 'Your API',
      kind: `${apiStyle(env)}, ${{ 'cordon-jwt': 'a token Cordon signs per call', 'service-key': 'a service key', 'client-credentials': 'OAuth client credentials', none: 'no credentials' }[env.CORDON_BACKEND_AUTH ?? 'service-key'] ?? 'credentials'}`,
      facts: facts({
        Address: env.CORDON_BACKEND_URL ?? env.BILLING_URL,
        'Operations from': env.CORDON_BACKEND_SPEC_SOURCE ?? env.CORDON_BACKEND_GRAPHQL ?? env.CORDON_BACKEND_OPENAPI ?? env.CORDON_BACKEND_OPS ?? 'the demo billing API',
        ...Object.fromEntries(declaredApis(env).map((a) => [`API ${a.name}`, `${a.url}${a.identity === true ? '' : ' (not told who asks)'}`])),
        Rules: env.FACET_MANIFEST,
      }),
    },
    {
      id: 'signIn', name: "Your customers' sign-in", kind: identity === 'oidc' ? 'OIDC' : 'Demo sign-in',
      facts: facts({ Issuer: env.CORDON_OIDC_ISSUER ?? env.FACET_OIDC_ISSUER, 'Customer from': env.CORDON_OIDC_TENANT_CLAIM ?? env.FACET_OIDC_TENANT_CLAIM, 'Roles from': env.CORDON_OIDC_ROLES_CLAIM ?? env.FACET_OIDC_ROLES_CLAIM }),
    },
    {
      id: 'policy', name: 'Permissions', kind: { demo: 'Roles from the sign-in provider', webhook: 'Policy webhook', opa: 'Open Policy Agent', cerbos: 'Cerbos', permit: 'Permit.io' }[policy] ?? policy,
      facts: facts({ Address: env.CORDON_OPA_URL ?? env.CORDON_POLICY_WEBHOOK_URL ?? env.FACET_OPA_URL ?? env.FACET_CERBOS_URL ?? env.FACET_PERMIT_PDP_URL }),
    },
    {
      id: 'flags', name: 'Feature flags', kind: { demo: 'OpenFeature (flagd)', openfeature: 'OpenFeature', http: 'HTTP flag service' }[flags] ?? flags,
      facts: facts({ Address: env.CORDON_FLAGS_HTTP_URL, File: env.CORDON_FLAGD_FILE ?? env.FACET_FLAGD_FILE }),
    },
    { id: 'store', name: 'Activity log store', kind: env.FACET_STORE === 'postgres' ? 'Postgres' : 'In memory', facts: {} },
    {
      id: 'agents', name: 'AI hosts', kind: hosts.length === 0 ? 'Any MCP host' : hosts.map((h) => ({ claude: 'Claude', chatgpt: 'ChatGPT', copilot: 'Copilot', cursor: 'Cursor' })[h]).join(', '),
      facts: facts({ 'MCP server': env.CORDON_MCP_URL }),
    },
    {
      id: 'audit', name: 'Activity log', kind: webhooks.length === 0 ? 'Kept in Cordon' : `Also sent to ${String(webhooks.length)} customer collector${webhooks.length === 1 ? '' : 's'}`,
      facts: facts({
        '"What they saw" kept for': env.CORDON_SNAPSHOT_RETENTION_DAYS === undefined ? 'as long as the log' : `${env.CORDON_SNAPSHOT_RETENTION_DAYS} days`,
        Encrypted: list(env.CORDON_SNAPSHOT_KEYS).length > 0 ? 'yes, by Cordon' : 'by the database only',
      }),
    },
  ];
  const spec = env.CORDON_BACKEND_SPEC_SOURCE ?? env.CORDON_BACKEND_OPENAPI ?? env.FACET_OPENAPI;
  return {
    product: env.CORDON_PRODUCT ?? 'Your product',
    source: stackPath === undefined ? { kind: 'environment' } : { kind: 'file', path: stackPath },
    parts, frontend,
    agents: { ...(env.CORDON_MCP_URL === undefined ? {} : { mcpUrl: env.CORDON_MCP_URL }), hosts },
    api: {
      url: env.CORDON_BACKEND_URL ?? env.BILLING_URL ?? 'http://127.0.0.1:4200',
      ...(spec === undefined ? {} : { openapi: spec }),
      ...(env.FACET_MANIFEST === undefined ? {} : { manifest: env.FACET_MANIFEST }),
    },
    ...(env.CORDON_PUBLIC_URL === undefined ? {} : { publicUrl: env.CORDON_PUBLIC_URL }),
    collectors: webhooks,
    tenants: list(env.FACET_TENANTS),
  };
}

/**
 * A stack file for the setup running now, so an install configured by environment settings can move to
 * one file. Secrets are written as references to the environment settings that hold them.
 */
export function exportStack(env: Env): string {
  const ref = (k: string) => (env[k] === undefined ? undefined : `\${${k}}`);
  const v = describeStack(env);
  const authKind = env.CORDON_BACKEND_AUTH ?? 'service-key';
  const pick = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T;
  const s = pick({
    version: 1,
    product: v.product,
    publicUrl: env.CORDON_PUBLIC_URL,
    frontend: v.frontend.length === 0 ? undefined : v.frontend,
    api: pick({
      url: env.CORDON_BACKEND_URL ?? env.BILLING_URL ?? 'http://127.0.0.1:4200',
      ...(apiStyle(env) === 'GraphQL'
        ? { graphql: env.CORDON_BACKEND_SPEC_SOURCE ?? env.CORDON_BACKEND_GRAPHQL }
        : { openapi: env.CORDON_BACKEND_SPEC_SOURCE ?? env.CORDON_BACKEND_OPENAPI }),
      ops: env.CORDON_BACKEND_OPS,
      auth: authKind === 'cordon-jwt' ? { kind: authKind, audience: env.CORDON_BACKEND_AUDIENCE ?? '' }
        : authKind === 'client-credentials' ? pick({ kind: authKind, tokenUrl: env.CORDON_BACKEND_TOKEN_URL, clientId: env.CORDON_BACKEND_CLIENT_ID, clientSecret: '${CORDON_BACKEND_CLIENT_SECRET}', scope: env.CORDON_BACKEND_SCOPE, audience: env.CORDON_BACKEND_AUDIENCE })
        : authKind === 'none' ? { kind: authKind }
        : pick({ kind: 'service-key', key: env.CORDON_BACKEND_SERVICE_KEY !== undefined ? '${CORDON_BACKEND_SERVICE_KEY}' : '${BILLING_SERVICE_KEY}', header: env.CORDON_BACKEND_KEY_HEADER }),
      tenantHeader: env.CORDON_BACKEND_TENANT_HEADER, userHeader: env.CORDON_BACKEND_USER_HEADER,
    }),
    apis: declaredApis(env).length === 0 ? undefined : declaredApis(env),
    manifest: env.FACET_MANIFEST,
    signIn: env.CORDON_IDENTITY_PROVIDER === 'oidc' ? pick({
      kind: 'oidc', issuer: env.CORDON_OIDC_ISSUER, jwksUrl: env.CORDON_OIDC_JWKS_URL, audience: env.CORDON_OIDC_AUDIENCE,
      tenantClaim: env.CORDON_OIDC_TENANT_CLAIM, rolesClaim: env.CORDON_OIDC_ROLES_CLAIM, emailClaim: env.CORDON_OIDC_EMAIL_CLAIM, userClaim: env.CORDON_OIDC_USER_CLAIM, fixedTenant: env.CORDON_OIDC_FIXED_TENANT,
    }) : { kind: 'demo' },
    policy: env.CORDON_POLICY_PROVIDER === 'webhook' ? pick({ kind: 'webhook', url: env.CORDON_POLICY_WEBHOOK_URL, secret: ref('CORDON_POLICY_WEBHOOK_SECRET') })
      : env.CORDON_POLICY_PROVIDER === 'opa' ? pick({ kind: 'opa', url: env.CORDON_OPA_URL, policyPath: env.CORDON_OPA_POLICY_PATH, token: ref('CORDON_OPA_TOKEN') })
      : { kind: 'demo' },
    flags: env.CORDON_FLAG_PROVIDER === 'http' ? pick({ kind: 'http', url: env.CORDON_FLAGS_HTTP_URL, token: ref('CORDON_FLAGS_HTTP_TOKEN'), hmacSecret: ref('CORDON_FLAGS_HTTP_HMAC_SECRET') })
      : env.CORDON_FLAG_PROVIDER === 'openfeature' ? pick({ kind: 'openfeature', file: env.CORDON_FLAGD_FILE })
      : { kind: 'demo' },
    store: env.FACET_STORE === 'postgres' ? { kind: 'postgres', url: '${DATABASE_URL}' } : { kind: 'memory' },
    agents: pick({ mcpUrl: env.CORDON_MCP_URL, hosts: v.agents.hosts }),
    audit: pick({
      retentionDays: env.CORDON_SNAPSHOT_RETENTION_DAYS === undefined ? undefined : Number(env.CORDON_SNAPSHOT_RETENTION_DAYS),
      encryptionKeys: ref('CORDON_SNAPSHOT_KEYS'),
    }),
    tenants: v.tenants.length === 0 ? undefined : v.tenants,
  });
  return `# Cordon's setup, written from the running install. Secrets stay in the environment: each \${NAME} below is read from it.\n${stringify(s)}`;
}

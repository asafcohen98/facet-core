// Production configuration from the environment: connecting Cordon to the company's own IdP.
import { readFileSync } from 'node:fs';
import { BILLING_REST_OPS, clientCredentialsAuth, cordonAssertionAuth, type CordonAssertionOptions, createCerbosPolicy, createOpaPolicy, createPermitPolicy, noBackendAuth, opsFromOpenApi, opsFromYaml, serviceKeyAuth, type RestBackendOptions, type RestOp, type OidcAuthOptions, type PolicyEngine } from '@facet/adapters';
import { tenantRulesFromJson, type LimitSettings, type TenantRulesSource } from '@facet/engine';
import { loadApiDescription } from '@facet/manifest';
import { z } from 'zod';

type Env = Readonly<Record<string, string | undefined>>;

const required = (env: Env, k: string): string => {
  const v = env[k]?.trim();
  if (v === undefined || v === '') throw new Error(`${k} is required when FACET_AUTH=oidc`);
  return v;
};
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** role → permissions, from a JSON file such as `{ "support": ["invoices:read", "refunds:create"] }`. */
export function parsePermissions(json: string): Record<string, string[]> {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('permissions: expected an object of role → permission list');
  const out: Record<string, string[]> = {};
  for (const [role, perms] of Object.entries(raw)) {
    if (!Array.isArray(perms) || !perms.every((p) => typeof p === 'string')) throw new Error(`permissions.${role}: expected a list of permission names`);
    out[role] = perms as string[];
  }
  return out;
}

/**
 * FACET_OIDC_ISSUER, FACET_OIDC_AUDIENCE (comma-separated) and FACET_OIDC_PERMISSIONS (a JSON file) are
 * required. Optional: FACET_OIDC_TENANT_CLAIM, FACET_OIDC_ROLES_CLAIM, FACET_OIDC_ATTRIBUTES (comma-separated),
 * FACET_OIDC_SCOPES_ARE_PERMISSIONS=1, FACET_OIDC_FIXED_TENANT (one organisation), FACET_OIDC_JWKS_URI, FACET_OIDC_ALLOW_INSECURE=1 (local http IdPs only).
 */
export function oidcOptionsFromEnv(env: Env, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): OidcAuthOptions {
  const audience = list(required(env, 'FACET_OIDC_AUDIENCE'));
  const attributes = list(env.FACET_OIDC_ATTRIBUTES);
  return {
    issuer: required(env, 'FACET_OIDC_ISSUER'),
    audience: audience.length === 1 ? (audience[0] ?? '') : audience,
    // With a policy engine (FACET_POLICY=opa or cerbos) the decisions are its own, so the role map is optional.
    permissions: (env.FACET_POLICY === 'opa' || env.FACET_POLICY === 'cerbos' || env.FACET_POLICY === 'permit') && env.FACET_OIDC_PERMISSIONS === undefined ? {} : parsePermissions(readFile(required(env, 'FACET_OIDC_PERMISSIONS'))),
    claims: {
      ...(env.FACET_OIDC_TENANT_CLAIM === undefined ? {} : { tenant: env.FACET_OIDC_TENANT_CLAIM }),
      ...(env.FACET_OIDC_ROLES_CLAIM === undefined ? {} : { roles: env.FACET_OIDC_ROLES_CLAIM }),
      ...(attributes.length === 0 ? {} : { attributes }),
    },
    scopesArePermissions: env.FACET_OIDC_SCOPES_ARE_PERMISSIONS === '1',
    ...(env.FACET_OIDC_FIXED_TENANT === undefined ? {} : { fixedTenant: env.FACET_OIDC_FIXED_TENANT }),
    allowInsecure: env.FACET_OIDC_ALLOW_INSECURE === '1',
    ...(env.FACET_OIDC_JWKS_URI === undefined ? {} : { jwksUri: env.FACET_OIDC_JWKS_URI }),
  };
}

/**
 * FACET_POLICY=opa puts Open Policy Agent behind the IdP: roles and decisions are asked of OPA on every call.
 * FACET_OPA_URL is required; FACET_OPA_PACKAGE (default cordon) and FACET_OPA_TOKEN are optional.
 * FACET_POLICY=cerbos asks a Cerbos PDP for each decision (roles stay the IdP's). FACET_CERBOS_URL is
 * required; FACET_CERBOS_TENANT_SCOPE=1 sends the tenant as the Cerbos scope, FACET_CERBOS_POLICY_VERSION
 * picks a policy version.
 * FACET_POLICY=permit asks a Permit.io PDP (FACET_PERMIT_PDP_URL, FACET_PERMIT_API_KEY) for each decision.
 */
export function policyFromEnv(env: Env): PolicyEngine | undefined {
  const kind = env.FACET_POLICY ?? 'none';
  if (kind === 'none') return undefined;
  if (kind === 'cerbos') {
    const url = env.FACET_CERBOS_URL?.trim();
    if (url === undefined || url === '') throw new Error('FACET_CERBOS_URL is required when FACET_POLICY=cerbos');
    return createCerbosPolicy({ url, tenantScope: env.FACET_CERBOS_TENANT_SCOPE === '1', ...(env.FACET_CERBOS_POLICY_VERSION === undefined ? {} : { policyVersion: env.FACET_CERBOS_POLICY_VERSION }) });
  }
  if (kind === 'permit') {
    const url = env.FACET_PERMIT_PDP_URL?.trim();
    const apiKey = env.FACET_PERMIT_API_KEY?.trim();
    if (url === undefined || url === '' || apiKey === undefined || apiKey === '') throw new Error('FACET_PERMIT_PDP_URL and FACET_PERMIT_API_KEY are required when FACET_POLICY=permit');
    return createPermitPolicy({ url, apiKey });
  }
  if (kind !== 'opa') throw new Error('FACET_POLICY must be none, opa, cerbos or permit');
  const url = env.FACET_OPA_URL?.trim();
  if (url === undefined || url === '') throw new Error('FACET_OPA_URL is required when FACET_POLICY=opa');
  return createOpaPolicy({ url, ...(env.FACET_OPA_PACKAGE === undefined ? {} : { package: env.FACET_OPA_PACKAGE }), ...(env.FACET_OPA_TOKEN === undefined ? {} : { token: env.FACET_OPA_TOKEN }) });
}

/** FACET_STORE=postgres (with DATABASE_URL) keeps the audit log, approvals and used capabilities in Postgres. */
export function storeKindFromEnv(env: Env): 'memory' | 'postgres' {
  const kind = env.FACET_STORE ?? 'memory';
  if (kind !== 'memory' && kind !== 'postgres') throw new Error('FACET_STORE must be memory or postgres');
  if (kind === 'postgres' && (env.DATABASE_URL ?? '').trim() === '') throw new Error('DATABASE_URL is required when FACET_STORE=postgres');
  return kind;
}

/** FACET_CAPABILITIES=redis (with REDIS_URL) checks single-use capabilities in Redis instead of the store. */
export function capabilitiesFromEnv(env: Env): 'store' | { redisUrl: string } {
  const kind = env.FACET_CAPABILITIES ?? 'store';
  if (kind === 'store') return 'store';
  if (kind !== 'redis') throw new Error('FACET_CAPABILITIES must be store or redis');
  const url = env.REDIS_URL?.trim();
  if (url === undefined || url === '') throw new Error('REDIS_URL is required when FACET_CAPABILITIES=redis');
  return { redisUrl: url };
}

/** How Cordon proves itself to one API. */
export type ApiAuth =
  | { readonly kind: 'none' }
  | { readonly kind: 'service-key'; readonly key: string; readonly header?: string | undefined }
  | { readonly kind: 'client-credentials'; readonly tokenUrl: string; readonly clientId: string; readonly clientSecret: string; readonly scope?: string | undefined; readonly audience?: string | undefined }
  | { readonly kind: 'cordon-jwt'; readonly audience: string };

function backendAuth(a: ApiAuth, issuer: string | undefined, signingKey: CordonAssertionOptions['key'] | undefined) {
  switch (a.kind) {
    case 'none': return noBackendAuth;
    case 'service-key': return serviceKeyAuth(a.key, a.header);
    case 'client-credentials': return clientCredentialsAuth({ tokenUrl: a.tokenUrl, clientId: a.clientId, clientSecret: a.clientSecret, ...(a.scope === undefined ? {} : { scope: a.scope }), ...(a.audience === undefined ? {} : { audience: a.audience }) });
    case 'cordon-jwt':
      if (signingKey === undefined) throw new Error('cordon-jwt needs Cordon\'s signing key');
      if (issuer === undefined || issuer === '') throw new Error('cordon-jwt needs CORDON_PUBLIC_URL (the tokens\' issuer)');
      return cordonAssertionAuth({ key: signingKey, issuer, audience: a.audience });
  }
}

/** The operations an API description file offers: OpenAPI 3, Swagger 2.0 or a GraphQL schema. */
export const opsFromDescription = (text: string): Record<string, RestOp> => opsFromOpenApi(loadApiDescription(text).doc);

/** The main API's auth, from CORDON_BACKEND_AUTH and its settings. */
export function mainApiAuth(env: Env): ApiAuth {
  const kind = env.CORDON_BACKEND_AUTH ?? 'service-key';
  switch (kind) {
    case 'none': return { kind };
    case 'service-key': return { kind, key: env.CORDON_BACKEND_SERVICE_KEY ?? env.BILLING_SERVICE_KEY ?? 'billing_service_key_local_only', header: env.CORDON_BACKEND_KEY_HEADER };
    case 'client-credentials': return {
      kind, tokenUrl: required(env, 'CORDON_BACKEND_TOKEN_URL'), clientId: required(env, 'CORDON_BACKEND_CLIENT_ID'), clientSecret: required(env, 'CORDON_BACKEND_CLIENT_SECRET'),
      scope: env.CORDON_BACKEND_SCOPE, audience: env.CORDON_BACKEND_AUDIENCE,
    };
    case 'cordon-jwt': return { kind, audience: required(env, 'CORDON_BACKEND_AUDIENCE') };
    default: throw new Error('CORDON_BACKEND_AUTH must be cordon-jwt, service-key, client-credentials or none');
  }
}

/** The main API's description file: a GraphQL schema (CORDON_BACKEND_GRAPHQL) or an OpenAPI or Swagger file. */
export const mainApiSpec = (env: Env): string | undefined => env.CORDON_BACKEND_GRAPHQL ?? env.CORDON_BACKEND_OPENAPI;

/**
 * The company's main backend, from the environment:
 *   CORDON_BACKEND_URL (or BILLING_URL)
 *   CORDON_BACKEND_OPENAPI (an OpenAPI 3 or Swagger 2.0 file), CORDON_BACKEND_GRAPHQL (a GraphQL schema, SDL
 *     or introspection JSON; the URL is the GraphQL endpoint), or CORDON_BACKEND_OPS (a YAML ops file);
 *     none: the demo billing API's operations. A URL or `auto` is fetched at start-up (see api-sources.ts).
 *   CORDON_BACKEND_AUTH = cordon-jwt (a 60 s token Cordon signs per call; CORDON_BACKEND_AUDIENCE, issuer CORDON_PUBLIC_URL)
 *                       | service-key (CORDON_BACKEND_SERVICE_KEY or BILLING_SERVICE_KEY; CORDON_BACKEND_KEY_HEADER to send it as x-api-key and the like)
 *                       | client-credentials (CORDON_BACKEND_TOKEN_URL, _CLIENT_ID, _CLIENT_SECRET, _SCOPE?, _AUDIENCE?)
 *                       | none
 *   CORDON_BACKEND_TENANT_HEADER / CORDON_BACKEND_USER_HEADER (defaults x-tenant-id / x-user-id)
 * Every operation the manifest calls must exist (here or in another API, see otherApisFromEnv), or the proxy refuses to start.
 */
export function backendFromEnv(
  env: Env, manifestOps: readonly string[], readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
  /** Cordon's own signing key, for CORDON_BACKEND_AUTH=cordon-jwt. */
  signingKey?: CordonAssertionOptions['key'],
): RestBackendOptions {
  const baseUrl = env.CORDON_BACKEND_URL ?? env.BILLING_URL ?? 'http://127.0.0.1:4200';
  const spec = mainApiSpec(env);
  const ops: Readonly<Record<string, RestOp>> = spec !== undefined
    ? opsFromDescription(readFile(spec))
    : env.CORDON_BACKEND_OPS !== undefined ? opsFromYaml(readFile(env.CORDON_BACKEND_OPS)) : BILLING_REST_OPS;
  const others = otherApiNames(env);
  const mine = manifestOps.filter((op) => !others.some((n) => op.startsWith(`${n}.`)));
  const missing = mine.filter((op) => !Object.hasOwn(ops, op));
  if (missing.length > 0) throw new Error(`the manifest calls backend operations that are not configured: ${missing.join(', ')}`);
  const clash = Object.keys(ops).find((op) => others.some((n) => op.startsWith(`${n}.`)));
  if (clash !== undefined) throw new Error(`the main API's operation ${clash} starts with the name of another API; rename that API`);
  return {
    baseUrl, ops, auth: backendAuth(mainApiAuth(env), env.CORDON_PUBLIC_URL, signingKey),
    ...(env.CORDON_BACKEND_TENANT_HEADER === undefined ? {} : { tenantHeader: env.CORDON_BACKEND_TENANT_HEADER }),
    ...(env.CORDON_BACKEND_USER_HEADER === undefined ? {} : { userHeader: env.CORDON_BACKEND_USER_HEADER }),
  };
}

const ApiAuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('service-key'), key: z.string().min(1), header: z.string().max(64).optional() }).strict(),
  z.object({ kind: z.literal('client-credentials'), tokenUrl: z.url(), clientId: z.string().min(1), clientSecret: z.string().min(1), scope: z.string().optional(), audience: z.string().optional() }).strict(),
  z.object({ kind: z.literal('cordon-jwt'), audience: z.string().min(1) }).strict(),
]);
/** One more API Cordon calls, as CORDON_APIS lists it. */
export const OtherApi = z.object({
  /** Its operations are named `name.operationId` in the manifest. */
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lowercase letters, digits and "_"'),
  url: z.url(),
  openapi: z.string().max(2000).optional(),
  graphql: z.string().max(2000).optional(),
  ops: z.string().max(300).optional(),
  auth: ApiAuthSchema,
  /** Send the tenant and user headers. Default false: a third party learns nothing of who asks. */
  identity: z.boolean().default(false),
  tenantHeader: z.string().max(80).optional(),
  userHeader: z.string().max(80).optional(),
}).strict().refine((a) => [a.openapi, a.graphql, a.ops].filter((x) => x !== undefined).length === 1, 'give exactly one of openapi, graphql or ops');
export type OtherApi = z.infer<typeof OtherApi>;

/** CORDON_APIS: the other APIs Cordon calls (a BFF, third-party services), as a JSON list. */
export function otherApisFromEnv(env: Env): OtherApi[] {
  const raw = env.CORDON_APIS?.trim();
  if (raw === undefined || raw === '') return [];
  const r = z.array(OtherApi).max(20).safeParse(JSON.parse(raw));
  if (!r.success) throw new Error(`CORDON_APIS: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const names = r.data.map((a) => a.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) throw new Error(`CORDON_APIS: two APIs are named ${twice}`);
  return r.data;
}
const otherApiNames = (env: Env) => otherApisFromEnv(env).map((a) => a.name);

/** Each other API as a backend, with the operations the manifest calls on it checked. */
export function otherBackendsFromEnv(
  env: Env, manifestOps: readonly string[], readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'), signingKey?: CordonAssertionOptions['key'],
): { name: string; options: RestBackendOptions }[] {
  return otherApisFromEnv(env).map((a) => {
    const spec = a.graphql ?? a.openapi;
    const ops = spec !== undefined ? opsFromDescription(readFile(spec)) : opsFromYaml(readFile(a.ops ?? ''));
    const missing = manifestOps.filter((op) => op.startsWith(`${a.name}.`)).map((op) => op.slice(a.name.length + 1)).filter((op) => !Object.hasOwn(ops, op));
    if (missing.length > 0) throw new Error(`the manifest calls operations of ${a.name} that its API does not offer: ${missing.join(', ')}`);
    return {
      name: a.name,
      options: {
        baseUrl: a.url, ops, auth: backendAuth(a.auth, env.CORDON_PUBLIC_URL, signingKey), sendIdentity: a.identity,
        ...(a.tenantHeader === undefined ? {} : { tenantHeader: a.tenantHeader }), ...(a.userHeader === undefined ? {} : { userHeader: a.userHeader }),
      },
    };
  });
}

/**
 * How the proxy serves callers. CORDON_RATE_LIMIT_PER_MINUTE (default 600) and
 * CORDON_ACTION_RATE_LIMIT_PER_MINUTE (default 60) are per caller and per instance; 0 turns limiting
 * off. CORDON_TRUST_PROXY=1 (or a list of the load balancer's addresses) behind an ingress.
 */
export function servingFromEnv(env: Env): { rateLimit: false | { perMinute: number; actionsPerMinute: number } | undefined; trustProxy: boolean | string } {
  const count = (k: string): number | undefined => {
    const v = env[k]?.trim();
    if (v === undefined || v === '') return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${k} must be a whole number (0 turns limiting off)`);
    return n;
  };
  const perMinute = count('CORDON_RATE_LIMIT_PER_MINUTE');
  const actionsPerMinute = count('CORDON_ACTION_RATE_LIMIT_PER_MINUTE');
  const off = perMinute === 0 || actionsPerMinute === 0;
  const trust = env.CORDON_TRUST_PROXY?.trim();
  return {
    rateLimit: off ? false : perMinute === undefined && actionsPerMinute === undefined ? undefined : { perMinute: perMinute ?? 600, actionsPerMinute: actionsPerMinute ?? 60 },
    trustProxy: trust === undefined || trust === '' || trust === '0' ? false : trust === '1' || trust === 'true' ? true : trust,
  };
}

/**
 * What happens to "what they saw" payloads. CORDON_SNAPSHOT_RETENTION_DAYS: purge render payloads
 * older than this (the audit entries and their hashes stay). Unset: keep them. CORDON_SNAPSHOT_KEYS:
 * comma-separated base64 32-byte keys; the first encrypts, all decrypt. Unset: stored as is (rely on
 * the database's own encryption at rest).
 */
export function snapshotsFromEnv(env: Env): { retentionDays: number | undefined; keys: string[] } {
  const d = env.CORDON_SNAPSHOT_RETENTION_DAYS?.trim();
  let retentionDays: number | undefined;
  if (d !== undefined && d !== '') {
    retentionDays = Number(d);
    if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error('CORDON_SNAPSHOT_RETENTION_DAYS must be a whole number of days, 1 or more');
  }
  return { retentionDays, keys: list(env.CORDON_SNAPSHOT_KEYS) };
}

/**
 * Budgets per organisation and per person, counted after sign-in (see @facet/engine limits):
 *   CORDON_TENANT_ACTIONS_PER_MINUTE, CORDON_PERSON_ACTIONS_PER_MINUTE, CORDON_TENANT_RENDERS_PER_MINUTE
 *   CORDON_TENANT_LIMITS  JSON, per organisation: {"acme": {"actionsPerTenant": 120, "rendersPerTenant": 2000}}
 * Unset: no budget (the per-caller limits above still apply).
 */
export function limitsFromEnv(env: Env): LimitSettings | undefined {
  const num = (k: string): number | undefined => {
    const v = env[k];
    if (v === undefined || v.trim() === '') return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${k} must be a whole number`);
    return n;
  };
  let tenants: LimitSettings['tenants'];
  if (env.CORDON_TENANT_LIMITS !== undefined && env.CORDON_TENANT_LIMITS.trim() !== '') {
    const raw = JSON.parse(env.CORDON_TENANT_LIMITS) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('CORDON_TENANT_LIMITS must be a JSON object');
    tenants = Object.fromEntries(Object.entries(raw as Record<string, Record<string, unknown>>).map(([t, v]) => [t, {
      ...(typeof v.actionsPerTenant === 'number' ? { actionsPerTenant: v.actionsPerTenant } : {}),
      ...(typeof v.rendersPerTenant === 'number' ? { rendersPerTenant: v.rendersPerTenant } : {}),
    }]));
  }
  const tenantActions = num('CORDON_TENANT_ACTIONS_PER_MINUTE');
  const personActions = num('CORDON_PERSON_ACTIONS_PER_MINUTE');
  const tenantRenders = num('CORDON_TENANT_RENDERS_PER_MINUTE');
  const s: LimitSettings = {
    ...(tenantActions === undefined ? {} : { actionsPerTenant: tenantActions }),
    ...(personActions === undefined ? {} : { actionsPerPerson: personActions }),
    ...(tenantRenders === undefined ? {} : { rendersPerTenant: tenantRenders }),
    ...(tenants === undefined ? {} : { tenants }),
  };
  return Object.keys(s).length === 0 ? undefined : s;
}

/**
 * Rules each customer organisation adds; they can only narrow the manifest (see @facet/engine
 * tenant-rules): CORDON_TENANT_RULES (JSON) or CORDON_TENANT_RULES_FILE (a JSON file), e.g.
 *   {"northwind": {"hide": ["invoices.card_last4"], "actions": {"invoices.refund": {"approvalAbove": {"input": "amount", "above": 250}, "agents": "never"}}}}
 */
export function tenantRulesFromEnv(env: Env, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): TenantRulesSource | undefined {
  const text = env.CORDON_TENANT_RULES?.trim() || (env.CORDON_TENANT_RULES_FILE === undefined ? undefined : readFile(env.CORDON_TENANT_RULES_FILE));
  return text === undefined || text === '' ? undefined : tenantRulesFromJson(text);
}

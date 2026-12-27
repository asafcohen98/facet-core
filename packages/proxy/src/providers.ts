// Chooses the identity, policy and flag providers from the environment. All three default to `demo`,
// in which case the proxy runs the demo stack exactly as before (main.ts never reaches this file).
//
//   CORDON_IDENTITY_PROVIDER = demo | oidc
//   CORDON_POLICY_PROVIDER   = demo | webhook | opa
//   CORDON_FLAG_PROVIDER     = demo | openfeature | http
//   CORDON_RENDER_CACHE_TTL_MS (default 15000; the Action Gate never uses the cache)
import {
  createDemoFlagProvider, createDemoIdentity, createDemoPolicyProvider, createHttpFlagProvider, createMockAuth, createMockFlags,
  createIssuerRouter, createOidcIdentity, createOpaPolicyProvider, createOpenFeatureFlagProvider, createWebhookPolicyProvider, DEMO_FLAGS, DEMO_OPERATOR_PERMISSIONS, DEMO_PERMISSIONS, DEMO_USERS,
  fromProviders, type AuthAdapter, type FlagProvider, type FlagsAdapter, type IdentityProvider, type PolicyProvider,
} from '@facet/adapters';
import { OpenFeature, type Provider } from '@openfeature/server-sdk';

type Env = Readonly<Record<string, string | undefined>>;

export interface ProviderKinds {
  readonly identity: 'demo' | 'oidc';
  readonly policy: 'demo' | 'webhook' | 'opa';
  readonly flags: 'demo' | 'openfeature' | 'http';
}

const pick = <T extends string>(env: Env, name: string, allowed: readonly T[]): T => {
  const v = (env[name] ?? 'demo').trim();
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`${name} must be one of ${allowed.join(', ')}`);
  return v as T;
};
const need = (env: Env, name: string, why: string): string => {
  const v = env[name]?.trim();
  if (v === undefined || v === '') throw new Error(`${name} is required ${why}`);
  return v;
};
const opt = (env: Env, name: string): string | undefined => {
  const v = env[name]?.trim();
  return v === undefined || v === '' ? undefined : v;
};
/** `{ [key]: value }` when the variable is set, `{}` otherwise. */
const optional = <K extends string>(env: Env, name: string, key: K): { [P in K]?: string } => {
  const v = opt(env, name);
  return (v === undefined ? {} : { [key]: v }) as { [P in K]?: string };
};
const ms = (env: Env, name: string, d: number): number => {
  const v = opt(env, name);
  if (v === undefined) return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 600_000) throw new Error(`${name} must be a whole number of milliseconds`);
  return n;
};

export function providerKindsFromEnv(env: Env): ProviderKinds {
  return {
    identity: pick(env, 'CORDON_IDENTITY_PROVIDER', ['demo', 'oidc'] as const),
    policy: pick(env, 'CORDON_POLICY_PROVIDER', ['demo', 'webhook', 'opa'] as const),
    flags: pick(env, 'CORDON_FLAG_PROVIDER', ['demo', 'openfeature', 'http'] as const),
  };
}

export const allDemo = (k: ProviderKinds) => k.identity === 'demo' && k.policy === 'demo' && k.flags === 'demo';

export interface ProviderDeps {
  /** The OpenFeature provider for CORDON_FLAG_PROVIDER=openfeature (flagd, LaunchDarkly…). */
  readonly openFeatureProvider?: () => Provider;
}

/** Builds the engine's auth and flags from the chosen providers. */
export async function providersFromEnv(env: Env, deps: ProviderDeps = {}): Promise<{ auth: AuthAdapter; flags: FlagsAdapter; kinds: ProviderKinds }> {
  const kinds = providerKindsFromEnv(env);
  const timeoutMs = ms(env, 'CORDON_PROVIDER_TIMEOUT_MS', 150);
  // The mocked company, for whichever seams stay on demo.
  const mockAuth = await createMockAuth({ users: DEMO_USERS, permissions: DEMO_PERMISSIONS });

  const companyIdentity: IdentityProvider = kinds.identity === 'demo'
    ? createDemoIdentity(mockAuth)
    : createOidcIdentity({
      jwksUrl: need(env, 'CORDON_OIDC_JWKS_URL', 'when CORDON_IDENTITY_PROVIDER=oidc'),
      issuer: need(env, 'CORDON_OIDC_ISSUER', 'when CORDON_IDENTITY_PROVIDER=oidc'),
      audience: need(env, 'CORDON_OIDC_AUDIENCE', 'when CORDON_IDENTITY_PROVIDER=oidc'),
      ...optional(env, 'CORDON_OIDC_TENANT_CLAIM', 'tenantClaim'),
      ...optional(env, 'CORDON_OIDC_ROLES_CLAIM', 'rolesClaim'),
      ...optional(env, 'CORDON_OIDC_EMAIL_CLAIM', 'emailClaim'),
      ...optional(env, 'CORDON_OIDC_USER_CLAIM', 'userClaim'),
      ...optional(env, 'CORDON_OIDC_FIXED_TENANT', 'fixedTenant'),
      claims: (opt(env, 'CORDON_OIDC_CLAIMS') ?? '').split(',').map((c) => c.trim()).filter(Boolean),
    });
  // CORDON_BROKER_ISSUER: also accept the tokens Cordon's OAuth broker issues for the proxy (MCP clients
  // signed in per employee). Its tokens always carry tid, roles and email.
  const brokerIssuer = opt(env, 'CORDON_BROKER_ISSUER')?.replace(/\/$/, '');
  const identity: IdentityProvider = brokerIssuer === undefined || kinds.identity !== 'oidc'
    ? companyIdentity
    : createIssuerRouter({
      [need(env, 'CORDON_OIDC_ISSUER', 'when CORDON_IDENTITY_PROVIDER=oidc')]: companyIdentity,
      [brokerIssuer]: createOidcIdentity({
        issuer: brokerIssuer,
        jwksUrl: opt(env, 'CORDON_BROKER_JWKS_URL') ?? `${brokerIssuer}/jwks`,
        audience: opt(env, 'CORDON_BROKER_AUDIENCE') ?? need(env, 'CORDON_OIDC_AUDIENCE', 'when CORDON_IDENTITY_PROVIDER=oidc'),
        algorithms: ['EdDSA'],
        claims: (opt(env, 'CORDON_OIDC_CLAIMS') ?? '').split(',').map((c) => c.trim()).filter(Boolean),
      }),
    });

  // With a real IdP and the demo policy, the demo's role → permission map decides from the token's roles.
  const roleMap: Pick<AuthAdapter, 'check'> = {
    check: async (p, permission) => (p.roles.some((r) => ({ ...DEMO_PERMISSIONS, ...DEMO_OPERATOR_PERMISSIONS })[r]?.includes(permission) === true) ? { allow: true } : { allow: false, reason: `None of your roles grants ${permission}.` }),
  };
  const policy: PolicyProvider = kinds.policy === 'demo'
    ? createDemoPolicyProvider(kinds.identity === 'demo' ? mockAuth : roleMap)
    : kinds.policy === 'webhook'
      ? createWebhookPolicyProvider({ url: need(env, 'CORDON_POLICY_WEBHOOK_URL', 'when CORDON_POLICY_PROVIDER=webhook'), timeoutMs, ...optional(env, 'CORDON_POLICY_WEBHOOK_SECRET', 'hmacSecret') })
      : createOpaPolicyProvider({ url: need(env, 'CORDON_OPA_URL', 'when CORDON_POLICY_PROVIDER=opa'), timeoutMs, ...optional(env, 'CORDON_OPA_POLICY_PATH', 'policyPath'), ...optional(env, 'CORDON_OPA_TOKEN', 'token') });

  let flags: FlagProvider;
  if (kinds.flags === 'demo') flags = createDemoFlagProvider(createMockFlags(DEMO_FLAGS));
  else if (kinds.flags === 'http') {
    flags = createHttpFlagProvider({
      url: need(env, 'CORDON_FLAGS_HTTP_URL', 'when CORDON_FLAG_PROVIDER=http'), timeoutMs,
      ...optional(env, 'CORDON_FLAGS_HTTP_TOKEN', 'bearer'),
      ...optional(env, 'CORDON_FLAGS_HTTP_HMAC_SECRET', 'hmacSecret'),
    });
  } else {
    if (deps.openFeatureProvider === undefined) throw new Error('CORDON_FLAG_PROVIDER=openfeature needs an OpenFeature provider');
    await OpenFeature.setProviderAndWait('cordon', deps.openFeatureProvider());
    flags = createOpenFeatureFlagProvider(OpenFeature.getClient('cordon'));
  }

  const composed = fromProviders({ identity, policy, flags, renderCacheTtlMs: ms(env, 'CORDON_RENDER_CACHE_TTL_MS', 15_000) });
  return { ...composed, kinds };
}

/**
 * A company install (FACET_DEMO=0, as the pilot kit, the Helm chart and the Acme install set) never starts on
 * the made-up demo people: a missed CORDON_IDENTITY_PROVIDER line stops the proxy with a message, instead of
 * running a demo where the company expected its own sign-in.
 */
export function assertCompanyMode(env: Env): void {
  if ((env.FACET_DEMO ?? '').trim() !== '0') return;
  const kinds = providerKindsFromEnv(env);
  if (kinds.identity === 'demo' && (env.FACET_AUTH ?? '').trim() !== 'oidc') {
    throw new Error('FACET_DEMO=0 marks a company install, but sign-in is still the demo\'s. Set CORDON_IDENTITY_PROVIDER=oidc and the CORDON_OIDC_* lines (docs/pilot-install.md).');
  }
}

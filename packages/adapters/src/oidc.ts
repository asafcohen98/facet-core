// A real AuthAdapter for any OpenID Connect IdP (Okta, Auth0, Microsoft Entra ID, Keycloak, Google…).
// It verifies the end user's access token against the IdP's published keys (JWKS, found by discovery),
// checks issuer, audience, expiry and algorithm, and reads the tenant, roles and attributes from claims
// the company names. Permissions come from a role → permission map, and optionally from OAuth scopes.
// Nothing is stored: keys are cached by jose and refetched when the IdP rotates them.
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload } from 'jose';
import { AuthError, type AuthAdapter, type Principal } from './types';

export interface OidcAuthOptions {
  /** The IdP's issuer, exactly as it appears in tokens' `iss` (e.g. https://acme.okta.com/oauth2/default). */
  readonly issuer: string;
  /** Who the token must be for: the API identifier the IdP puts in `aud`. */
  readonly audience: string | readonly string[];
  /** Where the IdP publishes its keys. Default: the `jwks_uri` from `{issuer}/.well-known/openid-configuration`. */
  readonly jwksUri?: string;
  /** Accepted signing algorithms. Asymmetric only: `none` and HMAC are never accepted. */
  readonly algorithms?: readonly ('RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512' | 'EdDSA')[];
  readonly claims?: {
    /** The claim naming the user's organisation (tenant). Required in every token unless `fixedTenant` is set. Default `tid`. */
    readonly tenant?: string;
    /** The claim listing the user's roles (an array, or a space-separated string). Default `roles`. */
    readonly roles?: string;
    /** Claims copied into the principal's attributes for manifest conditions (e.g. `department`). */
    readonly attributes?: readonly string[];
  };
  /** A single-organisation deployment (an internal copilot): every user belongs to this tenant, whatever the token says. */
  readonly fixedTenant?: string;
  /** role → permissions, as in the company's policy. A permission is granted if any of the user's roles grants it. */
  readonly permissions: Readonly<Record<string, readonly string[]>>;
  /** Also grant a permission when it is one of the token's OAuth scopes (`scope` or `scp`). Default false. */
  readonly scopesArePermissions?: boolean;
  /** Seconds of clock skew allowed on `exp` / `nbf`. Default 30. */
  readonly clockToleranceSeconds?: number;
  /** Minimum time between key refetches when a token names an unknown key id. Default 30 000 ms. */
  readonly keyRefetchCooldownMs?: number;
  /** Allow http:// issuers and key URLs (local development only). */
  readonly allowInsecure?: boolean;
  readonly clock?: () => number;
}

const DEFAULT_ALGS = ['RS256', 'PS256', 'ES256', 'EdDSA'] as const;

/**
 * Reads a claim by name. Namespaced claims (Auth0 `https://acme.com/roles`) are read as one key; a dotted
 * path (Keycloak `realm_access.roles`) is followed when no claim has that exact name.
 */
export function readClaim(payload: JWTPayload, name: string): unknown {
  if (Object.hasOwn(payload, name)) return payload[name];
  let v: unknown = payload;
  for (const part of name.split('.')) {
    if (typeof v !== 'object' || v === null || !Object.hasOwn(v, part)) return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

const asList = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string') return v.split(' ').filter(Boolean);
  return [];
};

function requireSecure(url: URL, allowInsecure: boolean, what: string): void {
  if (url.protocol === 'https:') return;
  if (allowInsecure && url.protocol === 'http:') return;
  throw new Error(`${what} must use https: ${url.href}`);
}

/** Finds the IdP's JWKS through OpenID discovery, and checks the document is the issuer's own. */
export async function discoverJwksUri(issuer: string, opts: { allowInsecure?: boolean; fetch?: typeof fetch } = {}): Promise<string> {
  const base = new URL(issuer.endsWith('/') ? issuer : `${issuer}/`);
  requireSecure(base, opts.allowInsecure ?? false, 'The issuer');
  const res = await (opts.fetch ?? fetch)(new URL('.well-known/openid-configuration', base), { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`OpenID discovery failed for ${issuer}: HTTP ${String(res.status)}`);
  const doc = (await res.json()) as { issuer?: unknown; jwks_uri?: unknown };
  if (doc.issuer !== issuer) throw new Error(`OpenID discovery for ${issuer} names another issuer: ${String(doc.issuer)}`);
  if (typeof doc.jwks_uri !== 'string') throw new Error(`OpenID discovery for ${issuer} has no jwks_uri`);
  requireSecure(new URL(doc.jwks_uri), opts.allowInsecure ?? false, 'The JWKS URL');
  return doc.jwks_uri;
}

export async function createOidcAuth(o: OidcAuthOptions): Promise<AuthAdapter> {
  const allowInsecure = o.allowInsecure ?? false;
  const jwksUri = o.jwksUri ?? (await discoverJwksUri(o.issuer, { allowInsecure }));
  const url = new URL(jwksUri);
  requireSecure(url, allowInsecure, 'The JWKS URL');
  // Cached; refetched (at most every 30 s) when a token names a key id it has not seen, i.e. after rotation.
  const jwks = createRemoteJWKSet(url, { cooldownDuration: o.keyRefetchCooldownMs ?? 30_000, cacheMaxAge: 10 * 60_000, timeoutDuration: 5000 });
  const tenantClaim = o.claims?.tenant ?? 'tid';
  const rolesClaim = o.claims?.roles ?? 'roles';
  const now = o.clock ?? Date.now;
  /** Scopes travel with the principal they came with (the engine passes that same object to check()). */
  const scopesOf = new WeakMap<Principal, ReadonlySet<string>>();

  return {
    async verify(token) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, jwks, {
          issuer: o.issuer,
          audience: typeof o.audience === 'string' ? o.audience : [...o.audience],
          algorithms: [...(o.algorithms ?? DEFAULT_ALGS)],
          clockTolerance: o.clockToleranceSeconds ?? 30,
          currentDate: new Date(now()),
          requiredClaims: ['sub', 'exp'],
        }));
      } catch (e) {
        throw new AuthError(e instanceof joseErrors.JWTExpired ? 'token expired' : 'invalid token');
      }
      const tenant = o.fixedTenant ?? readClaim(payload, tenantClaim);
      if (typeof tenant !== 'string' || tenant === '') throw new AuthError(`token has no ${tenantClaim} claim`);
      const attributes: Record<string, string> = {};
      for (const name of o.claims?.attributes ?? []) {
        const v = readClaim(payload, name);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') attributes[name.split('.').at(-1) ?? name] = String(v);
      }
      const principal: Principal = { tenantId: tenant, userId: String(payload.sub), roles: asList(readClaim(payload, rolesClaim)).slice(0, 50), attributes };
      if (o.scopesArePermissions === true) scopesOf.set(principal, new Set(asList(payload.scope ?? payload.scp)));
      return principal;
    },
    async check(principal, permission) {
      if (principal.roles.some((r) => (o.permissions[r] ?? []).includes(permission))) return { allow: true };
      if (scopesOf.get(principal)?.has(permission) === true) return { allow: true };
      return { allow: false, reason: `None of your roles grants ${permission}.` };
    },
  };
}

// Identity providers: the demo company's mocked IdP, and OIDC / JWT against the company's JWKS.
import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose';
import { readClaim } from '../oidc';
import { AuthError, type AuthAdapter } from '../types';
import type { IdentityProvider, VerifiedIdentity } from './types';

/** The demo: the mocked IdP's tokens, as today. */
export function createDemoIdentity(auth: Pick<AuthAdapter, 'verify'>): IdentityProvider {
  return {
    async verify(token) {
      const p = await auth.verify(token);
      return { sub: p.userId, tenantId: p.tenantId, roles: [...p.roles], claims: { ...p.attributes } };
    },
  };
}

export interface OidcIdentityOptions {
  readonly jwksUrl: string;
  readonly issuer: string;
  readonly audience: string | readonly string[];
  /** Claim with the tenant. Default `tid`. Not needed with fixedTenant. */
  readonly tenantClaim?: string;
  /** Claim with the roles or groups (array or space-separated). Default `roles`. */
  readonly rolesClaim?: string;
  /** Claim with the email. Default `email`. */
  readonly emailClaim?: string;
  /** Claim that names the person in the log and in approvals. Default `sub` (some IdPs make it a UUID; `email` or `preferred_username` reads better). */
  readonly userClaim?: string;
  /** Claims copied for manifest conditions and policy. */
  readonly claims?: readonly string[];
  /** The claim with the person's display name. Default `name`. */
  readonly nameClaim?: string;
  /** Every user belongs to this tenant (a single-company deployment). */
  readonly fixedTenant?: string;
  readonly algorithms?: readonly string[];
  readonly clockToleranceSeconds?: number;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? v.split(' ').filter(Boolean) : []);

/**
 * A delegated token (RFC 8693) names who acts for the person in `act`. Cordon's OAuth broker sets it on
 * every token it exchanges for an MCP client, with the client's id in `client_id`. Any other IdP that
 * issues `act` is read the same way. No `act`: the person themselves.
 */
export function agentOf(payload: Readonly<Record<string, unknown>>): string | undefined {
  const act = payload.act;
  if (typeof act !== 'object' || act === null) return undefined;
  const actor = (act as { sub?: unknown }).sub;
  const client = payload.client_id;
  const name = typeof client === 'string' && client !== '' ? client : typeof actor === 'string' && actor !== '' ? actor : 'agent';
  return name.slice(0, 200);
}

/** OIDC / JWT: the signature against the IdP's JWKS, then issuer, audience and expiry. Anything else is refused. */
export function createOidcIdentity(o: OidcIdentityOptions): IdentityProvider {
  const jwks = createRemoteJWKSet(new URL(o.jwksUrl), { cooldownDuration: 30_000, timeoutDuration: 2000 });
  return {
    async verify(token) {
      if (token === '') throw new AuthError('missing token');
      let payload;
      try {
        ({ payload } = await jwtVerify(token, jwks, {
          issuer: o.issuer,
          audience: typeof o.audience === 'string' ? o.audience : [...o.audience],
          algorithms: [...(o.algorithms ?? ['RS256', 'PS256', 'ES256', 'EdDSA'])],
          clockTolerance: o.clockToleranceSeconds ?? 30,
          requiredClaims: ['sub', 'exp'],
        }));
      } catch {
        throw new AuthError('the token is missing, expired or not signed by the company IdP');
      }
      const tenant = o.fixedTenant ?? readClaim(payload, o.tenantClaim ?? 'tid');
      if (typeof tenant !== 'string' || tenant === '') throw new AuthError('the token names no tenant');
      const email = readClaim(payload, o.emailClaim ?? 'email');
      const claims: Record<string, string> = {};
      for (const name of o.claims ?? []) {
        const v = readClaim(payload, name);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') claims[name] = String(v);
      }
      const named = o.userClaim === undefined ? undefined : readClaim(payload, o.userClaim);
      const agent = agentOf(payload);
      const display = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? [...v.trim()].filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('').slice(0, 100) : undefined);
      const name = display(readClaim(payload, o.nameClaim ?? 'name'));
      const agentName = agent === undefined ? undefined : display(payload.client_name);
      const id: VerifiedIdentity = {
        sub: typeof named === 'string' && named !== '' ? named : String(payload.sub), tenantId: tenant, roles: list(readClaim(payload, o.rolesClaim ?? 'roles')).slice(0, 50), claims,
        ...(typeof email === 'string' ? { email } : {}), ...(agent === undefined ? {} : { agent }),
        ...(name === undefined ? {} : { name }), ...(agentName === undefined ? {} : { agentName }),
      };
      return id;
    },
  };
}

/**
 * Several issuers, each with its own verifier, chosen by the token's `iss` (read before verifying, only
 * to pick the verifier, which then checks everything). Used when the proxy accepts both the company
 * IdP's tokens and the tokens Cordon's OAuth broker issues to MCP clients.
 */
export function createIssuerRouter(byIssuer: Readonly<Record<string, IdentityProvider>>): IdentityProvider {
  return {
    async verify(token) {
      let iss: unknown;
      try {
        iss = decodeJwt(token).iss;
      } catch {
        throw new AuthError('the token is not a JWT');
      }
      const provider = typeof iss === 'string' && Object.hasOwn(byIssuer, iss) ? byIssuer[iss] : undefined;
      if (provider === undefined) throw new AuthError('the token is not from a trusted issuer');
      return provider.verify(token);
    },
  };
}

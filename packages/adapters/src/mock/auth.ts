// Mock IdP + policy engine for the demo and tests, shaped like Okta (signed JWT with sub and tenant) plus
// Permit/OPA (roles and permissions looked up live, so a role change applies to the very next call).
// Not part of the product: real deployments plug in their own AuthAdapter.
import { SignJWT, generateKeyPair, jwtVerify } from 'jose';
import { AuthError, type AuthAdapter, type Principal } from '../types';

export interface MockUser {
  readonly id: string;
  readonly name: string;
  readonly tenantId: string;
  roles: string[];
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface MockAuthOptions {
  readonly users: readonly MockUser[];
  /** role → permissions. */
  readonly permissions: Readonly<Record<string, readonly string[]>>;
  readonly clock?: () => number;
}

const ISSUER = 'https://idp.mock.local';
const AUDIENCE = 'facet-proxy';

export interface MockAuth extends AuthAdapter {
  /** Signs a token for a known user, as the company's IdP would after sign-in. */
  tokenFor(userId: string, ttlSeconds?: number): Promise<string>;
  /** Changes a user's roles in the "policy engine" (the harness uses this to downgrade mid-session). */
  setRoles(userId: string, roles: readonly string[]): void;
  users(): readonly MockUser[];
}

export async function createMockAuth(opts: MockAuthOptions): Promise<MockAuth> {
  const { privateKey, publicKey } = await generateKeyPair('Ed25519');
  const now = opts.clock ?? Date.now;
  const users = new Map(opts.users.map((u) => [u.id, { ...u, roles: [...u.roles] }]));
  const find = (id: string): MockUser => {
    const u = users.get(id);
    if (u === undefined) throw new AuthError('unknown user');
    return u;
  };
  return {
    async tokenFor(userId, ttlSeconds = 3600) {
      const u = find(userId);
      const iat = Math.floor(now() / 1000);
      return new SignJWT({ tid: u.tenantId }).setProtectedHeader({ alg: 'EdDSA' }).setIssuer(ISSUER).setAudience(AUDIENCE)
        .setSubject(u.id).setIssuedAt(iat).setExpirationTime(iat + ttlSeconds).sign(privateKey);
    },
    async verify(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, publicKey, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['EdDSA'], currentDate: new Date(now()) }));
      } catch {
        throw new AuthError('invalid or expired token');
      }
      const u = find(String(payload.sub));
      if (payload.tid !== u.tenantId) throw new AuthError('tenant mismatch');
      return { tenantId: u.tenantId, userId: u.id, roles: [...u.roles], attributes: { ...(u.attributes ?? {}) } } satisfies Principal;
    },
    async check(p, permission) {
      const live = users.get(p.userId);
      if (live === undefined || live.tenantId !== p.tenantId) return { allow: false, reason: 'Unknown user.' };
      const allow = live.roles.some((r) => (opts.permissions[r] ?? []).includes(permission));
      return allow ? { allow } : { allow, reason: `None of your roles grants ${permission}.` };
    },
    setRoles(userId, roles) {
      find(userId).roles = [...roles];
    },
    users: () => [...users.values()],
  };
}

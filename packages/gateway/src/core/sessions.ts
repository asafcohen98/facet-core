// Element sessions: short-lived JWTs bound to tenant, user, role, element list and surface
// (CLAUDE.md). The browser holds only this token; upstream credentials never leave the gateway.
import { randomUUID } from 'node:crypto';
import { SignJWT, errors, jwtVerify } from 'jose';
import { SESSION_ALG, type SigningKeys } from './keys';

export const SESSION_ISSUER = 'facet-gateway';
export const SESSION_AUDIENCE = 'facet-element';
export const SURFACES = ['web', 'iframe', 'mcp'] as const;
export type Surface = (typeof SURFACES)[number];
export const MIN_TTL_SECONDS = 300;
export const MAX_TTL_SECONDS = 900;

export interface Session {
  readonly jti: string;
  readonly vendorId: string;
  readonly tenantId: string;
  /** The vendor's own id for the end user. Opaque to Facet. */
  readonly userId: string;
  readonly role: string;
  readonly elements: readonly string[];
  readonly surface: Surface;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface SessionRequest {
  readonly vendorId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly role: string;
  readonly elements: readonly string[];
  readonly surface: Surface;
  readonly ttlSeconds?: number;
}

export const ROLE_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const ELEMENT_PATTERN = /^[a-z][a-z0-9-]*(\.[a-zA-Z0-9_-]+)+$/;
const USER_PATTERN = /^[\w.@+-]{1,128}$/;

export class SessionError extends Error {}

export function validateSessionRequest(r: SessionRequest): void {
  if (!USER_PATTERN.test(r.userId)) throw new SessionError('user id must be 1-128 word characters, ".", "@", "+" or "-"');
  if (!ROLE_PATTERN.test(r.role)) throw new SessionError('role must be lowercase letters, digits and "-"');
  if (r.elements.length === 0 || r.elements.length > 50) throw new SessionError('between 1 and 50 elements');
  for (const e of r.elements) if (!ELEMENT_PATTERN.test(e)) throw new SessionError(`not an element name: ${e.slice(0, 80)}`);
  if (!(SURFACES as readonly string[]).includes(r.surface)) throw new SessionError('unknown surface');
  const ttl = r.ttlSeconds ?? 600;
  if (!Number.isInteger(ttl) || ttl < MIN_TTL_SECONDS || ttl > MAX_TTL_SECONDS) {
    throw new SessionError(`ttl must be ${String(MIN_TTL_SECONDS)} to ${String(MAX_TTL_SECONDS)} seconds`);
  }
}

export async function issueSession(keys: SigningKeys, r: SessionRequest, now = Date.now()): Promise<{ token: string; session: Session }> {
  validateSessionRequest(r);
  const iat = Math.floor(now / 1000);
  const exp = iat + (r.ttlSeconds ?? 600);
  const jti = randomUUID();
  const token = await new SignJWT({ vid: r.vendorId, tid: r.tenantId, rol: r.role, els: [...new Set(r.elements)], srf: r.surface })
    .setProtectedHeader({ alg: SESSION_ALG, kid: keys.kid, typ: 'facet-session+jwt' })
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setSubject(r.userId)
    .setJti(jti)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(keys.privateKey);
  return { token, session: { jti, vendorId: r.vendorId, tenantId: r.tenantId, userId: r.userId, role: r.role, elements: [...new Set(r.elements)], surface: r.surface, issuedAt: iat, expiresAt: exp } };
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;

/** Verifies signature, issuer, audience, type and expiry, then the claim shapes. Throws SessionError. */
export async function verifySession(keys: SigningKeys, token: string, now = Date.now()): Promise<Session> {
  if (token.length > 4096) throw new SessionError('token too long');
  try {
    const { payload, protectedHeader } = await jwtVerify(token, keys.publicKey, {
      algorithms: [SESSION_ALG],
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
      typ: 'facet-session+jwt',
      requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      currentDate: new Date(now),
      clockTolerance: 5,
      maxTokenAge: MAX_TTL_SECONDS + 5,
    });
    if (protectedHeader.kid !== keys.kid) throw new SessionError('unknown key');
    const { vid, tid, rol, els, srf, sub, jti, iat, exp } = payload;
    if (!isStr(vid) || !isStr(tid) || !isStr(rol) || !isStr(sub) || !isStr(jti)) throw new SessionError('malformed claims');
    if (!Array.isArray(els) || !els.every(isStr)) throw new SessionError('malformed elements');
    if (typeof srf !== 'string' || !(SURFACES as readonly string[]).includes(srf)) throw new SessionError('malformed surface');
    if (typeof iat !== 'number' || typeof exp !== 'number' || exp - iat > MAX_TTL_SECONDS) throw new SessionError('lifetime too long');
    return { jti, vendorId: vid, tenantId: tid, userId: sub, role: rol, elements: els, surface: srf as Surface, issuedAt: iat, expiresAt: exp };
  } catch (e) {
    if (e instanceof SessionError) throw e;
    if (e instanceof errors.JOSEError) throw new SessionError(e.code);
    throw e;
  }
}

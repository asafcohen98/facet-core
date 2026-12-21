// Capability tokens: one per action the Render Gate offers. EdDSA JWT, 90 s, single-use, bound to the
// tenant, user, widget, action, record and render that produced it. The Action Gate accepts nothing else
// as authority for an action, and still re-checks everything behind it.
import { randomUUID } from 'node:crypto';
import { SignJWT, errors, jwtVerify } from 'jose';
import { SIGNING_ALG, type SigningKeys } from './keys';

export const CAPABILITY_TTL_SECONDS = 90;
const ISSUER = 'facet-proxy';
const AUDIENCE = 'facet-action';
const TYP = 'facet-capability+jwt';

export interface Capability {
  readonly jti: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly widget: string;
  readonly action: string;
  readonly recordId: string;
  readonly renderId: string;
  /** The AI agent the render was for, if any: the capability then only works for that same agent. */
  readonly agent?: string;
  readonly expiresAt: number;
}

export class CapabilityError extends Error {
  constructor(readonly code: 'invalid' | 'expired', message: string) {
    super(message);
  }
}

export async function issueCapability(keys: SigningKeys, c: Omit<Capability, 'jti' | 'expiresAt'>, now: number): Promise<{ token: string; capability: Capability }> {
  const iat = Math.floor(now / 1000);
  const exp = iat + CAPABILITY_TTL_SECONDS;
  const jti = randomUUID();
  const token = await new SignJWT({ tid: c.tenantId, wid: c.widget, act: c.action, rec: c.recordId, rid: c.renderId, ...(c.agent === undefined ? {} : { agt: c.agent }) })
    .setProtectedHeader({ alg: SIGNING_ALG, kid: keys.kid, typ: TYP })
    .setIssuer(ISSUER).setAudience(AUDIENCE).setSubject(c.userId).setJti(jti).setIssuedAt(iat).setExpirationTime(exp)
    .sign(keys.privateKey);
  return { token, capability: { ...c, jti, expiresAt: exp } };
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;

export async function verifyCapability(keys: SigningKeys, token: string, now: number): Promise<Capability> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) throw new CapabilityError('invalid', 'No valid capability.');
  try {
    const { payload } = await jwtVerify(token, (header) => {
      const key = header.kid === undefined ? undefined : keys.verifiers.get(header.kid);
      if (key === undefined) throw new CapabilityError('invalid', 'No valid capability.');
      return key;
    }, {
      algorithms: [SIGNING_ALG], issuer: ISSUER, audience: AUDIENCE, typ: TYP,
      requiredClaims: ['sub', 'jti', 'iat', 'exp'], currentDate: new Date(now), clockTolerance: 2, maxTokenAge: CAPABILITY_TTL_SECONDS + 2,
    });
    const { tid, wid, act, rec, rid, sub, jti, exp, agt } = payload;
    if (!str(tid) || !str(wid) || !str(act) || !str(rec) || !str(rid) || !str(sub) || !str(jti) || typeof exp !== 'number') throw new CapabilityError('invalid', 'Malformed capability.');
    if (agt !== undefined && !str(agt)) throw new CapabilityError('invalid', 'Malformed capability.');
    return { jti, tenantId: tid, userId: sub, widget: wid, action: act, recordId: rec, renderId: rid, ...(agt === undefined ? {} : { agent: agt }), expiresAt: exp };
  } catch (e) {
    if (e instanceof CapabilityError) throw e;
    if (e instanceof errors.JWTExpired) throw new CapabilityError('expired', 'This action expired; render the widget again.');
    throw new CapabilityError('invalid', 'No valid capability.');
  }
}

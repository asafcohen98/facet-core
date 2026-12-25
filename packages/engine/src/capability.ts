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
  /**
   * The widget's parameters the record was listed under (`owner` and `repo` for an issue): a record whose
   * address needs more than its own id is re-read and acted on at that same address, never another.
   */
  readonly scope?: Readonly<Record<string, string>>;
  readonly expiresAt: number;
}

const SCOPE_KEY = /^(?!__proto__$|constructor$|prototype$)[A-Za-z_][A-Za-z0-9_]{0,79}$/;
/** A scope as a capability may carry it: at most 10 names, each a plain parameter name with a short text value. */
function scopeOf(v: unknown): Record<string, string> | undefined | false {
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  if (entries.length > 10 || !entries.every(([k, x]) => SCOPE_KEY.test(k) && typeof x === 'string' && x.length <= 200)) return false;
  return Object.fromEntries(entries) as Record<string, string>;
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
  const token = await new SignJWT({ tid: c.tenantId, wid: c.widget, act: c.action, rec: c.recordId, rid: c.renderId, ...(c.agent === undefined ? {} : { agt: c.agent }), ...(c.scope === undefined || Object.keys(c.scope).length === 0 ? {} : { scp: c.scope }) })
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
    const { tid, wid, act, rec, rid, sub, jti, exp, agt, scp } = payload;
    const scope = scopeOf(scp);
    if (scope === false) throw new CapabilityError('invalid', 'Malformed capability.');
    if (!str(tid) || !str(wid) || !str(act) || !str(rec) || !str(rid) || !str(sub) || !str(jti) || typeof exp !== 'number') throw new CapabilityError('invalid', 'Malformed capability.');
    if (agt !== undefined && !str(agt)) throw new CapabilityError('invalid', 'Malformed capability.');
    return { jti, tenantId: tid, userId: sub, widget: wid, action: act, recordId: rec, renderId: rid, ...(agt === undefined ? {} : { agent: agt }), ...(scope === undefined ? {} : { scope }), expiresAt: exp };
  } catch (e) {
    if (e instanceof CapabilityError) throw e;
    if (e instanceof errors.JWTExpired) throw new CapabilityError('expired', 'This action expired; render the widget again.');
    throw new CapabilityError('invalid', 'No valid capability.');
  }
}

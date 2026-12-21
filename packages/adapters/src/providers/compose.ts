// Puts the three providers behind the engine's AuthAdapter and FlagsAdapter. The Render Gate may be
// answered from a short cache per (tenant, user, key or action); the Action Gate always asks live
// (bypassCache), and its fresh answer replaces whatever the cache held.
import { AuthError, type AuthAdapter, type FlagsAdapter, type Principal } from '../types';
import { DEFAULT_RENDER_CACHE_TTL_MS, type FlagProvider, type IdentityProvider, type PolicyDecision, type PolicyProvider } from './types';

export interface ComposeOptions {
  readonly identity: IdentityProvider;
  readonly policy: PolicyProvider;
  readonly flags: FlagProvider;
  /** Render Gate cache lifetime. 0 turns the cache off. Default 15 000 ms. */
  readonly renderCacheTtlMs?: number;
  readonly clock?: () => number;
  /** Largest number of cached answers (oldest dropped first). Default 10 000. */
  readonly maxEntries?: number;
}

class TtlCache<V> {
  private readonly map = new Map<string, { v: V; until: number }>();
  constructor(private readonly ttl: number, private readonly now: () => number, private readonly max: number) {}
  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (e === undefined) return undefined;
    if (e.until <= this.now()) {
      this.map.delete(k);
      return undefined;
    }
    return e.v;
  }
  set(k: string, v: V): void {
    if (this.ttl <= 0) return;
    this.map.delete(k);
    this.map.set(k, { v, until: this.now() + this.ttl });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

const key = (...parts: readonly string[]) => JSON.stringify(parts);

export function fromProviders(o: ComposeOptions): { auth: AuthAdapter; flags: FlagsAdapter } {
  const now = o.clock ?? Date.now;
  const ttl = o.renderCacheTtlMs ?? DEFAULT_RENDER_CACHE_TTL_MS;
  const max = o.maxEntries ?? 10_000;
  const decisions = new TtlCache<PolicyDecision>(ttl, now, max);
  const flagValues = new TtlCache<boolean>(ttl, now, max);

  const auth: AuthAdapter = {
    async verify(token) {
      const id = await o.identity.verify(token).catch((e: unknown) => {
        throw e instanceof AuthError ? e : new AuthError('the identity provider could not verify the token');
      });
      const p: Principal = { tenantId: id.tenantId, userId: id.sub, roles: [...id.roles], attributes: { ...id.claims, ...(id.email === undefined ? {} : { email: id.email }) }, ...(id.agent === undefined ? {} : { agent: id.agent }), ...(id.name === undefined ? {} : { name: id.name }), ...(id.agentName === undefined ? {} : { agentName: id.agentName }) };
      return p;
    },
    async check(p, permission, resource, opts) {
      const live = opts?.bypassCache === true;
      const k = key(p.tenantId, p.userId, p.agent ?? '', p.roles.join(' '), permission, resource?.type ?? '', resource?.id ?? '');
      if (!live) {
        const hit = decisions.get(k);
        if (hit !== undefined) return hit;
      }
      const { email, ...claims } = p.attributes;
      const d = await o.policy.authorize({
        subject: { id: p.userId, roles: p.roles, ...(email === undefined ? {} : { email }), claims, ...(p.agent === undefined ? {} : { agent: p.agent }) },
        tenantId: p.tenantId,
        action: permission,
        ...(resource === undefined ? {} : { resource }),
      }, { bypassCache: live }).catch((): PolicyDecision => ({ allow: false, reason: 'The policy service is not answering, so this is denied.', ruleCode: 'policy-unavailable' }));
      // A denial only because the service did not answer (or answered nonsense) is not its decision:
      // deny now, fail-closed, but ask again next time rather than keep a cold start for the whole TTL.
      if (d.ruleCode !== 'policy-unavailable' && d.ruleCode !== 'policy-malformed') decisions.set(k, d);
      return d;
    },
  };

  const flags: FlagsAdapter = {
    async evaluate(subject, keys, opts) {
      const live = opts?.bypassCache === true;
      const ctx = { sub: subject.userId, tenantId: subject.tenantId, roles: subject.roles ?? [] };
      const values = await Promise.all(keys.map(async (flag) => {
        const k = key(ctx.tenantId, ctx.sub, flag);
        if (!live) {
          const hit = flagValues.get(k);
          if (hit !== undefined) return hit;
        }
        const v = await o.flags.evaluate(flag, ctx, { bypassCache: live }).catch(() => false);
        flagValues.set(k, v === true);
        return v === true;
      }));
      return Object.fromEntries(keys.map((k, i) => [k, values[i] === true]));
    },
    ...(o.flags.onChange === undefined ? {} : { onChange: o.flags.onChange.bind(o.flags) }),
  };
  return { auth, flags };
}

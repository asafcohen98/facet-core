// Budgets per organisation and per person, counted after the token is verified, so nobody can spend
// another organisation's budget by naming it. A looping agent stops at its person's budget, and one
// organisation cannot use up the company backend for the others. Counted per Cordon instance, in
// one-minute windows.

export interface LimitSettings {
  /** Actions a minute for each organisation. Default: no limit. */
  readonly actionsPerTenant?: number;
  /** Actions a minute for each person (with or without an agent). Default: no limit. */
  readonly actionsPerPerson?: number;
  /** Screens a minute for each organisation. Default: no limit. */
  readonly rendersPerTenant?: number;
  /** A different budget for some organisations, by tenant id. */
  readonly tenants?: Readonly<Record<string, { readonly actionsPerTenant?: number; readonly rendersPerTenant?: number }>>;
}

export type LimitVerdict = { readonly ok: true } | { readonly ok: false; readonly rule: string; readonly reason: string; readonly retryAfterSeconds: number };

export interface Limiter {
  /** Counts one action (or render) for this person and organisation, or says which budget is spent. */
  take(kind: 'action' | 'render', tenantId: string, userId: string): LimitVerdict;
}

export function createLimiter(s: LimitSettings, clock: () => number = Date.now): Limiter {
  const counts = new Map<string, number>();
  let window = -1;
  const bump = (key: string, max: number | undefined): boolean => {
    if (max === undefined || max <= 0) return true;
    const n = counts.get(key) ?? 0;
    if (n >= max) return false;
    counts.set(key, n + 1);
    return true;
  };
  return {
    take(kind, tenantId, userId) {
      const now = clock();
      const w = Math.floor(now / 60_000);
      if (w !== window) {
        counts.clear();
        window = w;
      }
      const retryAfterSeconds = Math.max(1, Math.ceil(((w + 1) * 60_000 - now) / 1000));
      const t = s.tenants?.[tenantId];
      if (kind === 'render') {
        return bump(`r:t:${tenantId}`, t?.rendersPerTenant ?? s.rendersPerTenant)
          ? { ok: true }
          : { ok: false, rule: 'limit:tenant-renders', reason: 'Your organisation has reached its limit of screens for this minute.', retryAfterSeconds };
      }
      // Check the person's budget first, so one person's loop does not spend the organisation's.
      if ((s.actionsPerPerson ?? 0) > 0 && (counts.get(`a:p:${tenantId}:${userId}`) ?? 0) >= (s.actionsPerPerson ?? 0)) {
        return { ok: false, rule: 'limit:person-actions', reason: 'You have reached your limit of actions for this minute.', retryAfterSeconds };
      }
      if (!bump(`a:t:${tenantId}`, t?.actionsPerTenant ?? s.actionsPerTenant)) {
        return { ok: false, rule: 'limit:tenant-actions', reason: 'Your organisation has reached its limit of actions for this minute.', retryAfterSeconds };
      }
      bump(`a:p:${tenantId}:${userId}`, s.actionsPerPerson);
      return { ok: true };
    },
  };
}

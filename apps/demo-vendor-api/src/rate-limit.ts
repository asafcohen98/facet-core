/**
 * Fixed-window rate limiter per API key, like many vendor APIs.
 * Facet must never exceed it (CLAUDE.md, Scale: protect upstream APIs).
 */
export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the window resets. */
  resetSeconds: number;
}

export interface RateLimiter {
  take(key: string): RateLimitDecision;
}

export function createRateLimiter(opts: { limit: number; windowMs: number; clock?: () => number }): RateLimiter {
  const clock = opts.clock ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(key) {
      const now = clock();
      let w = windows.get(key);
      if (!w || now - w.start >= opts.windowMs) {
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      const resetSeconds = Math.max(1, Math.ceil((w.start + opts.windowMs - now) / 1000));
      if (w.count >= opts.limit) return { allowed: false, limit: opts.limit, remaining: 0, resetSeconds };
      w.count++;
      return { allowed: true, limit: opts.limit, remaining: opts.limit - w.count, resetSeconds };
    },
  };
}

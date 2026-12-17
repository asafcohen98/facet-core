// Fixed-window counters, per session and per kind of call. The memory version serves tests and
// single-process development; production uses the Redis version (stores/redis.ts) so every
// gateway replica shares one count.
export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  /** Milliseconds until the window resets. */
  readonly resetMs: number;
}

export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export class MemoryRateLimiter implements RateLimiter {
  readonly #windows = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const t = this.now();
    let w = this.#windows.get(key);
    if (w === undefined || w.resetAt <= t) {
      w = { count: 0, resetAt: t + windowMs };
      this.#windows.set(key, w);
    }
    w.count += 1;
    if (this.#windows.size > 50_000) {
      for (const [k, v] of this.#windows) if (v.resetAt <= t) this.#windows.delete(k);
    }
    return Promise.resolve({ allowed: w.count <= limit, remaining: Math.max(0, limit - w.count), resetMs: w.resetAt - t });
  }
}

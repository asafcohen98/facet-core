/**
 * Upstream rate limiter (CLAUDE.md, Scale: "per-upstream rate limits matching the upstream's own limits").
 *
 * Sliding log: a request is granted only if fewer than `limit` grants happened in the
 * last `windowMs`. That guarantees ANY interval of length windowMs holds at most `limit`
 * grants, so it is safe whether the upstream counts in fixed or sliding windows and
 * however its windows are aligned. Callers over the limit wait in a bounded FIFO queue
 * (backpressure); when the queue is full they fail fast instead of piling up.
 *
 * This instance is per process. With several gateway instances the log must be shared
 * (Redis, M3); the pure scheduling function below is what both implementations use.
 */

export class UpstreamBusyError extends Error {
  constructor(readonly upstream: string) {
    super(`upstream ${upstream} is at its rate limit and the queue is full`);
  }
}

/**
 * Earliest time >= now at which one more grant keeps every window within the limit.
 * `grants` must be ascending and already pruned to (now - windowMs, now].
 */
export function nextGrantTime(grants: readonly number[], now: number, limit: number, windowMs: number): number {
  if (grants.length < limit) return now;
  // The grant `limit` places back must leave the window first.
  const blocking = grants[grants.length - limit];
  return blocking === undefined ? now : Math.max(now, blocking + windowMs);
}

/** Drops grants that are no longer inside the window ending at `now`. */
export function prune(grants: number[], now: number, windowMs: number): void {
  let i = 0;
  while (i < grants.length && (grants[i] as number) <= now - windowMs) i++;
  if (i > 0) grants.splice(0, i);
}

export interface LimiterOptions {
  /** Upstream id, for errors and metrics. */
  upstream: string;
  /** The upstream's published limit. */
  limit: number;
  windowMs: number;
  /** Fraction kept in reserve for other clients and clock skew (0-0.5). */
  safetyMargin?: number;
  /** Max callers waiting; beyond this, acquire() rejects with UpstreamBusyError. */
  maxQueue?: number;
  clock?: () => number;
}

interface Waiter {
  resolve: () => void;
  reject: (e: Error) => void;
}

export class SlidingWindowLimiter {
  readonly effectiveLimit: number;
  private readonly grants: number[] = [];
  private readonly queue: Waiter[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly clock: () => number;
  private readonly maxQueue: number;
  /** Total grants, for metrics and tests. */
  granted = 0;
  rejected = 0;

  constructor(private readonly opts: LimiterOptions) {
    const margin = opts.safetyMargin ?? 0.1;
    if (!(margin >= 0 && margin <= 0.5)) throw new RangeError('safetyMargin must be within 0-0.5');
    if (!(opts.limit >= 1 && opts.windowMs > 0)) throw new RangeError('limit and windowMs must be positive');
    this.effectiveLimit = Math.max(1, Math.floor(opts.limit * (1 - margin)));
    this.maxQueue = opts.maxQueue ?? 1000;
    this.clock = opts.clock ?? Date.now;
  }

  /** Resolves when the caller may send one request upstream. */
  acquire(): Promise<void> {
    const now = this.clock();
    prune(this.grants, now, this.opts.windowMs);
    if (this.queue.length === 0 && nextGrantTime(this.grants, now, this.effectiveLimit, this.opts.windowMs) === now) {
      this.grant(now);
      return Promise.resolve();
    }
    if (this.queue.length >= this.maxQueue) {
      this.rejected++;
      return Promise.reject(new UpstreamBusyError(this.opts.upstream));
    }
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.schedule();
    });
  }

  /** Waiting callers right now. */
  get queued(): number {
    return this.queue.length;
  }

  /** Rejects every waiter (shutdown). */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const w of this.queue.splice(0)) w.reject(new UpstreamBusyError(this.opts.upstream));
  }

  private grant(at: number): void {
    this.grants.push(at);
    this.granted++;
  }

  private schedule(): void {
    if (this.timer || this.queue.length === 0) return;
    const now = this.clock();
    prune(this.grants, now, this.opts.windowMs);
    const at = nextGrantTime(this.grants, now, this.effectiveLimit, this.opts.windowMs);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.drain();
    }, at - now);
  }

  private drain(): void {
    const now = this.clock();
    prune(this.grants, now, this.opts.windowMs);
    while (this.queue.length > 0 && nextGrantTime(this.grants, now, this.effectiveLimit, this.opts.windowMs) === now) {
      this.grant(now);
      this.queue.shift()?.resolve();
    }
    this.schedule();
  }
}

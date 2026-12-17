import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlidingWindowLimiter, UpstreamBusyError, nextGrantTime, prune } from './limiter';

/** Max grants in any half-open interval [t, t + windowMs). */
function maxInAnyWindow(times: readonly number[], windowMs: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  let lo = 0;
  for (let hi = 0; hi < sorted.length; hi++) {
    while ((sorted[hi] as number) - (sorted[lo] as number) >= windowMs) lo++;
    best = Math.max(best, hi - lo + 1);
  }
  return best;
}

describe('nextGrantTime / prune', () => {
  it('grants immediately below the limit and waits for the oldest blocking grant at the limit', () => {
    expect(nextGrantTime([1, 2], 10, 3, 100)).toBe(10);
    expect(nextGrantTime([1, 2, 3], 10, 3, 100)).toBe(101);
    expect(nextGrantTime([1, 2, 3, 50], 60, 3, 100)).toBe(102);
  });

  it('prunes grants that left the window', () => {
    const g = [0, 50, 100, 150];
    prune(g, 150, 100);
    expect(g).toEqual([100, 150]);
  });
});

describe('SlidingWindowLimiter', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0, loopLimit: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  it('applies the safety margin', () => {
    expect(new SlidingWindowLimiter({ upstream: 'wazuh', limit: 300, windowMs: 60_000 }).effectiveLimit).toBe(270);
    expect(new SlidingWindowLimiter({ upstream: 'x', limit: 300, windowMs: 60_000, safetyMargin: 0 }).effectiveLimit).toBe(300);
    expect(() => new SlidingWindowLimiter({ upstream: 'x', limit: 300, windowMs: 60_000, safetyMargin: 0.9 })).toThrow();
  });

  it('never exceeds the limit in ANY window, for 1,000 embeds making 10,000 requests', async () => {
    const limiter = new SlidingWindowLimiter({ upstream: 'wazuh', limit: 300, windowMs: 60_000, safetyMargin: 0, maxQueue: 20_000 });
    const sent: number[] = [];
    const embeds = Array.from({ length: 1000 }, async (_, e) => {
      for (let i = 0; i < 10; i++) {
        // Embeds start at random-ish offsets and poll at different rates.
        await new Promise((r) => setTimeout(r, ((e * 37 + i * 101) % 5000) + 1));
        await limiter.acquire();
        sent.push(Date.now());
      }
    });
    const all = Promise.all(embeds);
    await vi.runAllTimersAsync();
    await all;
    expect(sent).toHaveLength(10_000);
    expect(maxInAnyWindow(sent, 60_000)).toBeLessThanOrEqual(300);
    // And it is not needlessly slow: 10,000 at 300/min needs at least 33 full windows.
    expect(Math.max(...sent)).toBeLessThan(35 * 60_000);
  });

  it('serves waiters first-in, first-out', async () => {
    const limiter = new SlidingWindowLimiter({ upstream: 'x', limit: 2, windowMs: 1000, safetyMargin: 0 });
    const order: number[] = [];
    const ps = [1, 2, 3, 4, 5].map((n) => limiter.acquire().then(() => order.push(n)));
    await vi.runAllTimersAsync();
    await Promise.all(ps);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it('applies backpressure: a full queue fails fast', async () => {
    const limiter = new SlidingWindowLimiter({ upstream: 'defectdojo', limit: 1, windowMs: 1000, safetyMargin: 0, maxQueue: 2 });
    await limiter.acquire();
    const waiting = [limiter.acquire(), limiter.acquire()];
    await expect(limiter.acquire()).rejects.toBeInstanceOf(UpstreamBusyError);
    expect(limiter.rejected).toBe(1);
    expect(limiter.queued).toBe(2);
    await vi.runAllTimersAsync();
    await Promise.all(waiting);
    expect(limiter.granted).toBe(3);
  });

  it('rejects waiters on close', async () => {
    const limiter = new SlidingWindowLimiter({ upstream: 'x', limit: 1, windowMs: 1000, safetyMargin: 0 });
    await limiter.acquire();
    const p = limiter.acquire();
    limiter.close();
    await expect(p).rejects.toBeInstanceOf(UpstreamBusyError);
  });
});

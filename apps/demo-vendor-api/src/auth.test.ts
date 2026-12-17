import { describe, expect, it } from 'vitest';
import { DEMO_API_KEYS, bearerToken, createKeyRing, parseApiKeys } from './auth';
import { createRateLimiter } from './rate-limit';

describe('auth', () => {
  it('parses org=key pairs and rejects malformed input', () => {
    expect(parseApiKeys('a=k1, b=k2')).toEqual({ a: 'k1', b: 'k2' });
    expect(parseApiKeys('a=k=with=equals')).toEqual({ a: 'k=with=equals' });
    for (const bad of ['a', '=k', 'a=']) expect(() => parseApiKeys(bad)).toThrow();
  });

  it('resolves keys to orgs, and nothing else', () => {
    const ring = createKeyRing(DEMO_API_KEYS);
    expect(ring.resolve('hv_demo_acme_bank_local_only')).toBe('acme-bank');
    expect(ring.resolve('hv_demo_borealis_local_only')).toBe('borealis-cu');
    expect(ring.resolve('hv_demo_acme_bank_local_onl')).toBeUndefined();
    expect(ring.resolve('')).toBeUndefined();
  });

  it('accepts only well-formed bearer headers', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    for (const bad of [undefined, '', 'bearer abc', 'Basic abc', 'Bearer ', 'Bearer a b', `Bearer ${'x'.repeat(513)}`]) {
      expect(bearerToken(bad)).toBeUndefined();
    }
  });
});

describe('rate limiter', () => {
  it('allows up to the limit per window, then resets', () => {
    let now = 0;
    const rl = createRateLimiter({ limit: 3, windowMs: 60_000, clock: () => now });
    expect([1, 2, 3].map(() => rl.take('a').allowed)).toEqual([true, true, true]);
    const denied = rl.take('a');
    expect(denied).toMatchObject({ allowed: false, remaining: 0, resetSeconds: 60 });
    expect(rl.take('b').allowed).toBe(true);
    now = 60_000;
    expect(rl.take('a')).toMatchObject({ allowed: true, remaining: 2 });
  });
});

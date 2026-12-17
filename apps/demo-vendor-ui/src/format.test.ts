import { describe, expect, it } from 'vitest';
import { clampScore, formatRelative, riskBand } from './format';

const now = Date.parse('2026-12-17T09:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();

describe('formatRelative', () => {
  it.each([
    [10, 'just now'],
    [90, '2 min ago'],
    [59 * 60, '59 min ago'],
    [3 * 3600, '3 h ago'],
    [3 * 86400, '3 d ago'],
    [-600, 'just now'],
  ])('%is ago → %s', (s, out) => expect(formatRelative(ago(s), now)).toBe(out));

  it('handles invalid dates', () => expect(formatRelative('not a date', now)).toBe('unknown'));
});

describe('risk', () => {
  it('bands scores at 30, 60 and 85', () => {
    expect([0, 29, 30, 59, 60, 84, 85, 100].map(riskBand)).toEqual(['low', 'low', 'elevated', 'elevated', 'high', 'high', 'critical', 'critical']);
  });
  it('clamps bad input', () => {
    expect([-5, 101, 42.6, Number.NaN, Infinity].map(clampScore)).toEqual([0, 100, 43, 0, 0]);
  });
});

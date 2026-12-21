import { describe, expect, it } from 'vitest';
import { createLimiter } from './limits';

describe('budgets per organisation and per person', () => {
  it('stops one person at their budget without spending the organisation\'s, and resets each minute', () => {
    let t = Date.parse('2026-12-21T09:00:10Z');
    const l = createLimiter({ actionsPerPerson: 2, actionsPerTenant: 3 }, () => t);
    expect(l.take('action', 'acme', 'sam').ok).toBe(true);
    expect(l.take('action', 'acme', 'sam').ok).toBe(true);
    expect(l.take('action', 'acme', 'sam')).toMatchObject({ ok: false, rule: 'limit:person-actions' });
    expect(l.take('action', 'acme', 'fiona').ok).toBe(true);
    expect(l.take('action', 'acme', 'lin')).toMatchObject({ ok: false, rule: 'limit:tenant-actions', retryAfterSeconds: 50 });
    expect(l.take('action', 'globex', 'sam').ok).toBe(true);
    t += 60_000;
    expect(l.take('action', 'acme', 'sam').ok).toBe(true);
  });

  it('gives an organisation its own budget, and counts screens apart from actions', () => {
    const l = createLimiter({ rendersPerTenant: 1, tenants: { big: { rendersPerTenant: 3 } } }, () => 0);
    expect(l.take('render', 'small', 'a').ok).toBe(true);
    expect(l.take('render', 'small', 'a')).toMatchObject({ ok: false, rule: 'limit:tenant-renders' });
    for (let i = 0; i < 3; i++) expect(l.take('render', 'big', 'a').ok).toBe(true);
    expect(l.take('render', 'big', 'a').ok).toBe(false);
    expect(l.take('action', 'small', 'a').ok).toBe(true);
  });
});

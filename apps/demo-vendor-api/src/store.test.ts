import { describe, expect, it } from 'vitest';
import { seedAll } from './seed';
import { BadCursorError, HalvardStore, decodeCursor, encodeCursor, paginate } from './store';
import { FIXED_NOW, fixedClock } from './test-helpers';

const fresh = () => new HalvardStore(seedAll(FIXED_NOW), fixedClock);

describe('pagination', () => {
  it('walks every item exactly once', () => {
    const items = Array.from({ length: 103 }, (_, i) => i);
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const p = paginate(items, { limit: 10, cursor });
      seen.push(...p.data);
      cursor = p.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(items);
  });

  it('clamps the limit and rejects bad cursors', () => {
    expect(paginate([1, 2, 3], { limit: 0 }).data).toEqual([1]);
    expect(decodeCursor(encodeCursor(7))).toBe(7);
    for (const bad of ['zzz', encodeCursor(-1), Buffer.from('{"o":1.5}').toString('base64url'), Buffer.from('[]').toString('base64url')]) {
      expect(() => decodeCursor(bad)).toThrow(BadCursorError);
    }
  });
});

describe('HalvardStore', () => {
  it('filters hosts, alerts and vulnerabilities', () => {
    const s = fresh();
    expect(s.listHosts('acme-bank', { status: 'isolated', limit: 200 }).data.every((h) => h.status === 'isolated')).toBe(true);
    expect(s.listHosts('acme-bank', { min_risk: 90, limit: 200 }).data.every((h) => h.risk_score >= 90)).toBe(true);
    const crit = s.listAlerts('acme-bank', { severity: 'critical', status: 'open', limit: 200 }).data;
    expect(crit.length).toBeGreaterThan(0);
    expect(crit.every((a) => a.severity === 'critical' && a.status === 'open')).toBe(true);
    expect(s.listVulnerabilities('acme-bank', { host: 'dc-01', limit: 200 }).data.every((v) => v.host === 'dc-01')).toBe(true);
  });

  it('orders alerts newest first and vulnerabilities by CVSS', () => {
    const s = fresh();
    const alerts = s.listAlerts('acme-bank', { limit: 200 }).data;
    for (let i = 1; i < alerts.length; i++) expect(alerts[i - 1]!.created_at >= alerts[i]!.created_at).toBe(true);
    const vulns = s.listVulnerabilities('acme-bank', { limit: 200 }).data;
    for (let i = 1; i < vulns.length; i++) expect(vulns[i - 1]!.cvss).toBeGreaterThanOrEqual(vulns[i]!.cvss);
  });

  it('isolates and releases a host, refusing no-op transitions', () => {
    const s = fresh();
    const h = s.listHosts('acme-bank', { status: 'online', limit: 1 }).data[0]!;
    expect(s.isolateHost('acme-bank', h.id)).toMatchObject({ ok: true, value: { status: 'isolated' } });
    expect(s.isolateHost('acme-bank', h.id)).toMatchObject({ ok: false, code: 'conflict' });
    expect(s.releaseHost('acme-bank', h.id)).toMatchObject({ ok: true, value: { status: 'online' } });
    expect(s.releaseHost('acme-bank', h.id)).toMatchObject({ ok: false, code: 'conflict' });
  });

  it('resolves an alert with a note and timestamp', () => {
    const s = fresh();
    const a = s.listAlerts('acme-bank', { status: 'open', limit: 1 }).data[0]!;
    const r = s.resolveAlert('acme-bank', a.id, 'benign');
    expect(r).toMatchObject({ ok: true, value: { status: 'resolved', resolution_note: 'benign', resolved_at: new Date(FIXED_NOW).toISOString() } });
    expect(s.resolveAlert('acme-bank', a.id, undefined)).toMatchObject({ ok: false, code: 'conflict' });
  });

  it('revokes all active sessions', () => {
    const s = fresh();
    const u = s.listUsers('acme-bank', { limit: 200 }).data.find((x) => x.active_sessions > 0)!;
    expect(s.revokeUserSessions('acme-bank', u.id)).toMatchObject({ ok: true, value: { revoked_sessions: u.active_sessions } });
    expect(s.getUser('acme-bank', u.id)!.active_sessions).toBe(0);
  });

  it('never returns or changes another org\'s records', () => {
    const s = fresh();
    const bHost = s.listHosts('borealis-cu', { limit: 1 }).data[0]!;
    const bAlert = s.listAlerts('borealis-cu', { status: 'open', limit: 1 }).data[0]!;
    const bUser = s.listUsers('borealis-cu', { limit: 1 }).data[0]!;
    expect(s.getHost('acme-bank', bHost.id)).toBeUndefined();
    expect(s.isolateHost('acme-bank', bHost.id)).toMatchObject({ ok: false, code: 'not_found' });
    expect(s.resolveAlert('acme-bank', bAlert.id, 'x')).toMatchObject({ ok: false, code: 'not_found' });
    expect(s.revokeUserSessions('acme-bank', bUser.id)).toMatchObject({ ok: false, code: 'not_found' });
    expect(s.getHost('borealis-cu', bHost.id)!.status).toBe(bHost.status);
  });

  it('does not share state with the seed passed in', () => {
    const data = seedAll(FIXED_NOW);
    const s = new HalvardStore(data, fixedClock);
    const h = s.listHosts('acme-bank', { status: 'online', limit: 1 }).data[0]!;
    s.isolateHost('acme-bank', h.id);
    expect(data[0]!.hosts.find((x) => x.id === h.id)!.status).toBe('online');
  });

  it('fails closed on an unknown org', () => {
    expect(() => fresh().listHosts('nope', {})).toThrow();
  });
});

describe('HalvardStore isolation of records', () => {
  it('returns copies: mutating a read result never changes the store', () => {
    const s = fresh();
    const page = s.listAlerts('acme-bank', { limit: 1 });
    page.data[0]!.title = 'tampered';
    expect(s.getAlert('acme-bank', page.data[0]!.id)!.title).not.toBe('tampered');
    const u = s.listUsers('acme-bank', { limit: 1 }).data[0]!;
    u.email = 'x@evil.example';
    expect(s.getUser('acme-bank', u.id)!.email).not.toBe('x@evil.example');
  });
});

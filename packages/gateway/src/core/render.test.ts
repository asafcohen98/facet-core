import { describe, expect, it } from 'vitest';
import type { Manifest } from '@facet/runtime';
import { MASK, decideRender, holds, inWindow, projectRecord, shapeList, toCsv, type RenderAllow, type Viewer } from './render';

const viewer = (over: Partial<Viewer> = {}): Viewer => ({ tenantId: 't', role: 'analyst', surface: 'web', tier: 'enterprise', dataResidency: 'eu-west', ...over });

const manifest = (render: Partial<Manifest['render']> = {}, lifecycle: Partial<Manifest['lifecycle']> = {}): Manifest => ({
  manifestVersion: 1, element: 'x.things', upstream: 'x', resource: 'things', title: 'Things', purpose: 'p', whenToUse: [], businessContext: 'c',
  fields: [
    { path: 'id', label: 'ID', classification: 'internal', review: 'approved', basis: 'b' },
    { path: 'name', label: 'Name', classification: 'public', review: 'approved', basis: 'b' },
    { path: 'email', label: 'Email', classification: 'pii', review: 'approved', basis: 'b' },
    { path: 'token', label: 'Token', classification: 'secret', review: 'approved', basis: 'b' },
    { path: 'os.name', label: 'OS', classification: 'internal', review: 'approved', basis: 'b' },
  ],
  actions: [],
  render: { timeWindows: [], masks: [], rowScopes: [], volume: [], export: [], copy: [], ...render },
  lifecycle: { version: '1.0.0', status: 'approved', owner: 'o', approvedBy: 'a', approvedAt: '2026-12-17T09:00:00Z', changelog: [{ version: '1.0.0', date: '2026-12-17', summary: 's' }], ...lifecycle },
} as Manifest);

const allow = (d: ReturnType<typeof decideRender>): RenderAllow => {
  if (d.decision === 'deny') throw new Error(d.rule);
  return d;
};
const now = Date.parse('2026-12-17T10:00:00Z');

describe('time windows', () => {
  const w = { days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const, start: '06:00', end: '22:00', timeZone: 'Europe/London' };
  it('reads the clock in the window’s own time zone', () => {
    expect(inWindow({ ...w, days: [...w.days] }, now)).toBe(true);
    expect(inWindow({ ...w, days: [...w.days] }, Date.parse('2026-12-17T22:00:00Z'))).toBe(false);
    expect(inWindow({ ...w, days: [...w.days] }, Date.parse('2026-12-20T10:00:00Z'))).toBe(false);
    // 05:30 UTC is 06:30 in Paris
    expect(inWindow({ ...w, days: [...w.days], timeZone: 'Europe/Paris' }, Date.parse('2026-12-17T05:30:00Z'))).toBe(true);
  });
  it('handles windows that span midnight', () => {
    const night = { days: ['fri' as const], start: '22:00', end: '02:00', timeZone: 'UTC' };
    expect(inWindow(night, Date.parse('2026-12-18T23:00:00Z'))).toBe(true); // Friday 23:00
    expect(inWindow(night, Date.parse('2026-12-19T01:00:00Z'))).toBe(true); // Saturday 01:00, Friday's window
    expect(inWindow(night, Date.parse('2026-12-20T01:00:00Z'))).toBe(false); // Sunday 01:00
  });
});

describe('row conditions', () => {
  it('matches values and lists, and never reads the prototype chain', () => {
    expect(holds({ field: 'tags', op: 'not-contains', value: 'tier-0' }, { tags: ['a'] })).toBe(true);
    expect(holds({ field: 'tags', op: 'contains', value: 'tier-0' }, { tags: ['tier-0'] })).toBe(true);
    expect(holds({ field: 'site.region', op: 'in', value: ['eu', 'uk'] }, { site: { region: 'uk' } })).toBe(true);
    expect(holds({ field: 'constructor', op: 'eq', value: 'x' }, {})).toBe(false);
    expect(holds({ field: 'toString', op: 'eq', value: 'x' }, {})).toBe(false);
  });
});

describe('row conditions fail closed', () => {
  it('a record without the field never passes, whatever the operator', () => {
    for (const op of ['eq', 'ne', 'in', 'not-in', 'contains', 'not-contains'] as const) {
      expect(holds({ field: 'tags', op, value: 'tier-0' }, { id: 1 }), op).toBe(false);
    }
  });
});

describe('render decision', () => {
  it('denies without an approved manifest, and after retirement', () => {
    expect(decideRender('x.things', undefined, viewer(), now)).toMatchObject({ decision: 'deny', rule: 'manifest:not-approved' });
    expect(decideRender('x.things', manifest({}, { status: 'deprecated', deprecatedOn: '2026-12-01' }), viewer(), now)).toMatchObject({ decision: 'deny', rule: 'manifest:x.things@1.0.0#lifecycle:retired' });
  });
  it('hides secrets by default and denies export and copy unless a rule allows them', () => {
    const d = allow(decideRender('x.things', manifest(), viewer(), now));
    expect(d.fields).toEqual({ id: 'clear', name: 'clear', email: 'clear', token: 'hidden', 'os.name': 'clear' });
    expect(d.export).toEqual({ allowed: false, rule: 'default:export-denied' });
    expect(d.copy).toEqual({ allowed: false, rule: 'default:copy-denied' });
  });
  it('lets hide win over mask, and the strictest volume rule win', () => {
    const d = allow(decideRender('x.things', manifest({
      masks: [
        { id: 'm1', when: {}, classifications: ['pii'], treatment: 'mask', reason: 'r' },
        { id: 'm2', when: { roles: ['analyst'] }, classifications: ['pii'], treatment: 'hide', reason: 'r' },
      ],
      volume: [{ id: 'v1', when: {}, maxRows: 50, reason: 'r' }, { id: 'v2', when: { tiers: ['enterprise'] }, maxRows: 10, readsPerMinute: 30, reason: 'r' }],
    }), viewer(), now));
    expect(d.fields.email).toBe('hidden');
    expect(d.maxRows).toEqual({ rule: 'manifest:x.things@1.0.0#v2', value: 10 });
    expect(d.decision).toBe('mask');
  });
  it('denies outside a render time window for the audience it names', () => {
    const m = manifest({ timeWindows: [{ id: 'office', when: { roles: ['contractor'] }, window: { days: ['sat'], start: '09:00', end: '17:00', timeZone: 'UTC' }, reason: 'Office hours only.' }] });
    expect(decideRender('x.things', m, viewer({ role: 'contractor' }), now)).toMatchObject({ decision: 'deny', rule: 'manifest:x.things@1.0.0#office' });
    expect(decideRender('x.things', m, viewer(), now).decision).toBe('allow');
  });
});

describe('shaping data', () => {
  const d = allow(decideRender('x.things', manifest({
    masks: [{ id: 'm', when: {}, classifications: ['pii'], treatment: 'mask', reason: 'r' }],
    rowScopes: [{ id: 's', when: {}, keep: [{ field: 'name', op: 'ne', value: 'secret-row' }], reason: 'r' }],
    volume: [{ id: 'v', when: {}, maxRows: 1, reason: 'r' }],
  }), viewer(), now));

  it('projects onto classified fields only and masks server-side', () => {
    const r = projectRecord({ id: 1, name: 'n', email: 'a@b.example', token: 'tok', extra: 'x', os: { name: 'linux', build: 'b' } }, d);
    expect(r).toEqual({ id: 1, name: 'n', email: MASK, os: { name: 'linux' } });
    expect(projectRecord({ email: 5 }, d)).toEqual({ email: null });
  });
  it('cannot be steered into prototype pollution by a hostile upstream', () => {
    const hostile = JSON.parse('{"__proto__": {"polluted": true}, "id": 1}') as unknown;
    const r = projectRecord(hostile, d);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(r)).toBe(Object.prototype);
  });
  it('scopes, caps and projects lists, and reports what it removed', () => {
    const body = { data: [{ id: 1, name: 'a', token: 't' }, { id: 2, name: 'secret-row' }, { id: 3, name: 'c' }], next: null };
    const shaped = shapeList(body, ['data'], d);
    expect(shaped).toEqual({ body: { data: [{ id: 1, name: 'a' }], next: null }, rowsRemoved: 1, rowsCapped: 1 });
  });
  it('writes CSV that spreadsheets cannot execute', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'plain, "quoted"' }, { a: '@SUM(1)', b: '-2' }], [{ path: 'a', label: 'A' }, { path: 'b', label: 'B' }]);
    expect(csv).toBe(`A,B\r\n"'=HYPERLINK(""x"")","plain, ""quoted"""\r\n'@SUM(1),'-2\r\n`);
  });
});

import { describe, expect, it } from 'vitest';
import type { Field } from '@facet/spec-parser';
import { absoluteTime, badgeTone, getPath, itemsAt, meterTone, pickColumns, relativeTime, titleField, toText } from './format';
import { halvard, resource } from '../test/fixtures';

const f = (path: string, kind: Field['kind'], extra: Partial<Field> = {}): Field => ({
  path, label: path, kind, type: 'string', nullable: false, required: true, sensitive: false, ...extra,
});

describe('getPath / itemsAt', () => {
  it('reads dotted paths and never walks into the prototype', () => {
    expect(getPath({ a: { b: 2 } }, 'a.b')).toBe(2);
    expect(getPath({ a: 1 }, '__proto__.polluted')).toBeUndefined();
    expect(getPath({}, 'constructor')).toBeUndefined();
    expect(getPath(null, 'a')).toBeUndefined();
  });
  it('finds the items under an envelope and drops non-objects', () => {
    expect(itemsAt({ data: { affected_items: [{ id: 1 }, 3, null] } }, ['data', 'affected_items'])).toEqual([{ id: 1 }]);
    expect(itemsAt([{ id: 1 }], [])).toEqual([{ id: 1 }]);
    expect(itemsAt({ data: 'x' }, ['data'])).toEqual([]);
  });
});

describe('tones', () => {
  it('maps severities and states to tones, unknown to gray', () => {
    expect(badgeTone('critical')).toBe('danger');
    expect(badgeTone('High')).toBe('danger');
    expect(badgeTone('medium')).toBe('warning');
    expect(badgeTone('resolved')).toBe('success');
    expect(badgeTone('isolated')).not.toBe('success');
    expect(badgeTone('banana')).toBe('gray');
    expect(badgeTone(4)).toBe('gray');
  });
  it('colours risk meters by threshold', () => {
    expect([meterTone(10), meterTone(40), meterTone(69), meterTone(70)]).toEqual(['success', 'warning', 'warning', 'danger']);
  });
});

describe('time and text', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  it('formats relative and absolute times, passing bad input through', () => {
    expect(relativeTime('2026-12-17T10:00:00Z', now)).toBe('2 hr. ago');
    expect(relativeTime('2026-12-14T12:00:00Z', now)).toBe('3 days ago');
    expect(relativeTime('not a date', now)).toBe('not a date');
    expect(absoluteTime('2026-12-17T10:00:00Z')).toBe('Dec 17, 2026, 10:00 AM');
  });
  it('masks sensitive values and stringifies everything else', () => {
    expect(toText(f('api_key', 'text', { sensitive: true }), 'sk_live_123')).toBe('••••••');
    expect(toText(f('ok', 'boolean'), false)).toBe('No');
    expect(toText(f('tags', 'list'), ['a', { b: 1 }])).toBe('a, …');
    expect(toText(f('x', 'text'), null)).toBe('—');
    expect(toText(f('x', 'text'), '<b>bold</b>')).toBe('<b>bold</b>');
  });
});

describe('columns from the spec', () => {
  it('puts the name first and leaves descriptions, secrets and objects to the detail view', () => {
    const alerts = resource('alerts');
    const cols = pickColumns(alerts.fields).map((c) => c.path);
    expect(cols[0]).toBe('title');
    expect(cols).toContain('severity');
    expect(cols).not.toContain('description');
    expect(cols.length).toBeLessThanOrEqual(7);
  });
  it('uses the hostname as a host title', () => {
    expect(titleField(resource('hosts').fields)?.path).toBe('hostname');
  });
  it('covers every Halvard resource with at least two columns', () => {
    for (const r of halvard.resources) expect(pickColumns(r.fields).length, r.id).toBeGreaterThanOrEqual(2);
  });
  it('respects the maximum', () => {
    const many = Array.from({ length: 20 }, (_, i) => f(`f${String(i)}`, 'text'));
    expect(pickColumns(many, 5)).toHaveLength(5);
  });
});

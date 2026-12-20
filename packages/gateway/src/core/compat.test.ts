import { describe, expect, it } from 'vitest';
import { renamesSince, toPinnedList, toPinnedRecord } from './compat';

const lifecycle = (version: string, changelog: { version: string; renames?: { from: string; to: string }[] }[]) => ({
  lifecycle: { version, status: 'approved' as const, owner: 'pm', changelog: changelog.map((c) => ({ date: '2026-12-20', note: 'n', ...c })) },
});

describe('compat: renames since a pinned version', () => {
  const m = lifecycle('1.2.0', [
    { version: '1.0.0' },
    { version: '1.1.0', renames: [{ from: 'hostname', to: 'host_name' }] },
    { version: '1.2.0', renames: [{ from: 'host_name', to: 'device.name' }] },
  ]);

  it('lists the renames newer than the pin, newest first', () => {
    expect(renamesSince(m, '1.0.0')).toEqual([{ from: 'host_name', to: 'device.name' }, { from: 'hostname', to: 'host_name' }]);
    expect(renamesSince(m, '1.1.0')).toEqual([{ from: 'host_name', to: 'device.name' }]);
    expect(renamesSince(m, '1.2.0')).toEqual([]);
  });

  it('refuses versions the element never had', () => {
    expect(renamesSince(m, '0.9.0')).toBeUndefined();
    expect(renamesSince(m, 'latest')).toBeUndefined();
    expect(renamesSince(m, '1.0.0; drop')).toBeUndefined();
  });

  it('walks a record back through every rename, nested paths included', () => {
    const rec = { id: 'h1', device: { name: 'acme-ws-0142', os: 'Linux' }, site: 'London' };
    expect(toPinnedRecord(rec, renamesSince(m, '1.0.0') ?? [])).toEqual({ id: 'h1', device: { os: 'Linux' }, site: 'London', hostname: 'acme-ws-0142' });
    expect(rec.device.name).toBe('acme-ws-0142'); // input untouched
  });

  it('does not invent fields that are absent, and reads own properties only', () => {
    expect(toPinnedRecord({ id: 'h1' }, [{ from: 'hostname', to: 'host_name' }])).toEqual({ id: 'h1' });
    const proto = Object.create({ host_name: 'inherited' }) as Record<string, unknown>;
    proto.id = 'h2';
    expect(toPinnedRecord(proto, [{ from: 'hostname', to: 'host_name' }])).not.toHaveProperty('hostname');
    expect(toPinnedRecord({ host_name: 'x' }, [{ from: '__proto__', to: 'host_name' }])).not.toHaveProperty('polluted');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('translates list items and keeps the envelope', () => {
    const body = { data: [{ host_name: 'a' }, { host_name: 'b' }], next_cursor: 'c' };
    expect(toPinnedList(body, ['data'], [{ from: 'hostname', to: 'host_name' }])).toEqual({ data: [{ hostname: 'a' }, { hostname: 'b' }], next_cursor: 'c' });
    expect(toPinnedList(body, ['data'], [])).toBe(body);
  });
});

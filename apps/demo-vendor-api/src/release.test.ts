import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Validator } from '@seriousme/openapi-schema-validator';
import { buildOpenApi } from './openapi';
import { parseRelease } from './release';
import { buildServer } from './server';
import { ACME, fixedClock } from './test-helpers';

const nextPath = fileURLToPath(new URL('../../../specs/releases/halvard-next.json', import.meta.url));
type Spec = { info: { version: string }; components: { schemas: Record<string, { properties: Record<string, { enum?: string[] }>; required: string[] }> } };

describe('scripted next release (M4b fixture)', () => {
  const next = buildOpenApi('next') as unknown as Spec;

  it('is a valid OpenAPI document and matches the committed specs/releases/halvard-next.json', async () => {
    const res = await new Validator().validate(structuredClone(next) as Parameters<Validator['validate']>[0]);
    expect(res.valid).toBe(true);
    expect(JSON.parse(readFileSync(nextPath, 'utf8'))).toEqual(next);
  });

  it('renames hostname, adds site and retires the informational severity', () => {
    const host = next.components.schemas.Host;
    expect(next.info.version).toBe('1.1.0');
    expect(Object.keys(host?.properties ?? {})).toContain('host_name');
    expect(Object.keys(host?.properties ?? {})).not.toContain('hostname');
    expect(host?.required).toContain('site');
    expect(next.components.schemas.Alert?.properties.severity?.enum).not.toContain('informational');
    // The current release is untouched.
    const cur = buildOpenApi() as unknown as Spec;
    expect(Object.keys(cur.components.schemas.Host?.properties ?? {})).toContain('hostname');
  });

  it('serves the same data in the new shape', async () => {
    const cur = buildServer({ clock: fixedClock });
    const nxt = buildServer({ clock: fixedClock, release: 'next' });
    const a = (await cur.inject({ url: '/hosts?limit=5', headers: ACME })).json() as { data: Record<string, unknown>[] };
    const b = (await nxt.inject({ url: '/hosts?limit=5', headers: ACME })).json() as { data: Record<string, unknown>[] };
    expect(b.data.map((h) => h.host_name)).toEqual(a.data.map((h) => h.hostname));
    expect(b.data.every((h) => !('hostname' in h) && typeof h.site === 'string')).toBe(true);
    const alerts = (await nxt.inject({ url: '/alerts?limit=200', headers: ACME })).json() as { data: { severity: string }[] };
    expect(alerts.data.length).toBeGreaterThan(0);
    expect(alerts.data.some((x) => x.severity === 'informational')).toBe(false);
    const detail = (await nxt.inject({ url: `/hosts/${String(a.data[0]?.id)}`, headers: ACME })).json() as Record<string, unknown>;
    expect(detail.host_name).toBe(a.data[0]?.hostname);
  });

  it('accepts only known releases', () => {
    expect(parseRelease(undefined)).toBe('current');
    expect(parseRelease('next')).toBe('next');
    expect(() => parseRelease('v9')).toThrow();
  });
});

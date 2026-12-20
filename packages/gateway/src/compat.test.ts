// M4b: after a contract sync, the gateway serves the new version and, for embeds pinned to the old
// one, the old shape. The config comes from the real sync CLI run on a copy of config/.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer, PIN_HEADER } from './server';
import { ALL_TEST_ELEMENTS, createTestGateway, type TestGateway } from './testing';
import { loadUpstreams } from './upstreams';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
let dir: string;
let gw: TestGateway;
let app: FastifyInstance;

/** The fake upstream, speaking the next release: hostname is now host_name. */
function nextRelease(f: typeof fetch): typeof fetch {
  const rename = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rename);
    if (v && typeof v === 'object') {
      const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k === 'hostname' ? 'host_name' : k, rename(x)]));
      return 'host_name' in o ? { ...o, site: 'London HQ' } : o;
    }
    return v;
  };
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await f(input, init);
    const body = rename(await res.json());
    return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
  }) as typeof fetch;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'facet-sync-'));
  cpSync(join(ROOT, 'config'), join(dir, 'config'), { recursive: true });
  mkdirSync(join(dir, 'specs'));
  cpSync(join(ROOT, 'specs', 'halvard.json'), join(dir, 'specs', 'halvard.json'));
  execFileSync('pnpm', ['-s', 'sync', 'halvard',
    '--spec', 'specs/releases/halvard-next.json', '--contracts', 'specs/releases/halvard-ui-next.contracts.json',
    '--config', join(dir, 'config'), '--spec-root', dir, '--date', '2026-12-20'], { cwd: ROOT, stdio: 'pipe' });
  gw = await createTestGateway();
  const upstreams = loadUpstreams(ROOT, ['halvard'], { HALVARD_URL: 'http://halvard.test' }, { config: join(dir, 'config'), specs: dir });
  app = buildServer({ ...gw.deps, upstreams, fetch: nextRelease(gw.upstream.fetch) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const auth = async () => ({ authorization: `Bearer ${await gw.mint('acme', 'sam', 'soc-lead', ALL_TEST_ELEMENTS)}` });
type Hosts = { data: Record<string, unknown>[] };

describe('gateway after a contract sync', () => {
  it('serves the current version in the new shape: renamed field kept, unclassified new fields hidden', async () => {
    const res = await app.inject({ url: '/v1/upstreams/halvard/hosts', headers: await auth() });
    expect(res.statusCode).toBe(200);
    const rows = res.json<Hosts>().data;
    expect(rows[0]).toHaveProperty('host_name', 'acme-ws-0142');
    expect(rows[0]).not.toHaveProperty('hostname');
    expect(rows[0]).not.toHaveProperty('vendor_debug');
    expect(rows[0]).not.toHaveProperty('site');
  });

  it('serves an embed pinned to 1.0.0 the shape it was built for', async () => {
    const h = await auth();
    const res = await app.inject({ url: '/v1/upstreams/halvard/hosts', headers: { ...h, [PIN_HEADER]: '1.0.0' } });
    expect(res.statusCode).toBe(200);
    const rows = res.json<Hosts>().data;
    expect(rows.map((r) => r.hostname)).toEqual(['acme-ws-0142', 'acme-dc-01']);
    expect(rows[0]).not.toHaveProperty('host_name');
    const one = await app.inject({ url: '/v1/upstreams/halvard/hosts/hst_a1', headers: { ...h, [PIN_HEADER]: '1.0.0' } });
    expect(one.json()).toMatchObject({ hostname: 'acme-ws-0142' });
  });

  it('refuses a version the element never had', async () => {
    const res = await app.inject({ url: '/v1/upstreams/halvard/hosts', headers: { ...(await auth()), [PIN_HEADER]: '0.9.0' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'version_unavailable' });
  });

  it('publishes the re-synced mapping for the current version and the archived one for a pin', async () => {
    const h = await auth();
    const cur = (await app.inject({ url: '/v1/elements/halvard.hosts/mapping', headers: h })).json<{ version: string; library: { version: string }; mappings: { component: string; bindings: { target: string; source: string; reasons?: unknown }[] }[] }>();
    expect(cur.version).toBe('1.1.0');
    expect(cur.library.version).toBe('1.1.0');
    const table = cur.mappings.find((m) => m.component === 'HostsTable');
    expect(table?.bindings).toContainEqual(expect.objectContaining({ target: 'rows[].label', source: 'host_name' }));
    expect(table?.bindings.every((b) => b.reasons === undefined)).toBe(true);
    const old = (await app.inject({ url: '/v1/elements/halvard.hosts/mapping', headers: { ...h, [PIN_HEADER]: '1.0.0' } })).json<typeof cur>();
    expect(old.version).toBe('1.0.0');
    expect(old.library.version).toBe('0.0.0');
    expect(old.mappings.find((m) => m.component === 'HostsTable')?.bindings).toContainEqual(expect.objectContaining({ target: 'rows[].name', source: 'hostname' }));
  });

  it('keeps the alerts element on its previous version while its review is open', async () => {
    const res = (await app.inject({ url: '/v1/elements/halvard.alerts/mapping', headers: await auth() })).json<{ version: string; mappings: { bindings: { target: string; source: string }[] }[] }>();
    expect(res.version).toBe('1.0.0');
    expect(res.mappings[0]?.bindings).toContainEqual(expect.objectContaining({ target: 'items[].level', source: 'severity' }));
  });

  it('needs a session with the element, like any read', async () => {
    expect((await app.inject({ url: '/v1/elements/halvard.hosts/mapping' })).statusCode).toBe(401);
    const t = await gw.mint('acme', 'sam', 'soc-lead', ['halvard.alerts']);
    expect((await app.inject({ url: '/v1/elements/halvard.hosts/mapping', headers: { authorization: `Bearer ${t}` } })).statusCode).toBe(403);
  });
});

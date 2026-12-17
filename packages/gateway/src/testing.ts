// A complete gateway on memory stores with two tenants and a fake Halvard upstream, for unit tests,
// the tenant-escape suite and anything else that must not need Postgres, Redis or a network.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { encryptSecret, LocalFileKms } from './core/kms';
import { generatePem, loadSigningKeys } from './core/keys';
import { MemoryRateLimiter } from './core/ratelimit';
import { issueSession, type Surface } from './core/sessions';
import { hashVendorKey, type GatewayDeps, type GatewayLimits } from './server';
import { MemorySessionState, MemoryStore } from './stores/memory';
import { loadUpstreams } from './upstreams';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const TEST_IDS = {
  vendor: '0f000000-0000-4000-8000-000000000001',
  otherVendor: '0f000000-0000-4000-8000-000000000002',
  acme: 'a0000000-0000-4000-8000-000000000001',
  borealis: 'b0000000-0000-4000-8000-000000000002',
  /** A tenant of another vendor. */
  orion: 'c0000000-0000-4000-8000-000000000003',
} as const;

export const TEST_VENDOR_KEY = 'fct_sk_test_halvard_0123456789abcdef';
export const TEST_OTHER_VENDOR_KEY = 'fct_sk_test_other_0123456789abcdef';
const UPSTREAM_KEYS: Record<string, string> = { [TEST_IDS.acme]: 'hv_test_acme', [TEST_IDS.borealis]: 'hv_test_borealis', [TEST_IDS.orion]: 'hv_test_orion' };

export interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly org: string;
  readonly body?: unknown;
}

/** A tiny Halvard: data depends on which tenant's key called. Records every call. */
export interface FakeHost {
  id: string;
  hostname: string;
  status: string;
  owner?: string;
  tags?: string[];
  /** Not in any manifest: must never leave the gateway. */
  vendor_debug?: string;
}

export function fakeHalvard(): { fetch: typeof fetch; calls: FakeCall[]; hosts: Record<string, FakeHost[]> } {
  const orgByKey: Record<string, string> = { hv_test_acme: 'acme', hv_test_borealis: 'borealis', hv_test_orion: 'orion' };
  const hosts: Record<string, FakeHost[]> = {
    acme: [
      { id: 'hst_a1', hostname: 'acme-ws-0142', status: 'online', owner: 'dana.levi@acme.example', tags: ['finance'], vendor_debug: 'shard-7' },
      { id: 'hst_a2', hostname: 'acme-dc-01', status: 'online', owner: 'it-infra@acme.example', tags: ['tier-0', 'domain-controller'], vendor_debug: 'shard-2' },
    ],
    borealis: [{ id: 'hst_b1', hostname: 'bcu-private-host', status: 'online' }],
    orion: [{ id: 'hst_o1', hostname: 'orion-host', status: 'online' }],
  };
  const calls: FakeCall[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const org = orgByKey[auth.replace(/^Bearer /, '')];
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    if (org === undefined) return json(401, { error: 'unauthorized' });
    calls.push({ method, path: `${url.pathname}${url.search}`, org, ...(body === undefined ? {} : { body }) });
    const list = hosts[org] ?? [];
    if (method === 'GET' && url.pathname === '/hosts') {
      // Cursor = offset, like many real APIs; the page size honours `limit` (default 50).
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const from = Number(url.searchParams.get('cursor') ?? '0');
      const page = list.slice(from, from + limit);
      return json(200, { data: page, next_cursor: from + limit < list.length ? String(from + limit) : null });
    }
    if (method === 'GET' && url.pathname === '/alerts') return json(200, { data: [], next_cursor: null });
    if (method === 'GET' && url.pathname === '/users') return json(200, { data: [{ id: `usr_${org}`, username: `${org}.admin`, email: `admin@${org}.example`, department: 'IT' }], next_cursor: null });
    let m = /^\/hosts\/([^/]+)$/.exec(url.pathname);
    if (method === 'GET' && m !== null) {
      const h = list.find((x) => x.id === m?.[1]);
      return h === undefined ? json(404, { error: 'not_found' }) : json(200, h);
    }
    m = /^\/hosts\/([^/]+)\/(isolate|release)$/.exec(url.pathname);
    if (method === 'POST' && m !== null) {
      const h = list.find((x) => x.id === m?.[1]);
      if (h === undefined) return json(404, { error: 'not_found' });
      h.status = m[2] === 'isolate' ? 'isolated' : 'online';
      return json(200, h);
    }
    m = /^\/alerts\/([^/]+)\/resolve$/.exec(url.pathname);
    if (method === 'POST' && m !== null) return json(200, { id: m[1], status: 'resolved' });
    return json(404, { error: 'not_found' });
  }) as typeof fetch;
  return { fetch: f, calls, hosts };
}

export interface TestGateway {
  readonly deps: GatewayDeps;
  readonly store: MemoryStore;
  readonly upstream: ReturnType<typeof fakeHalvard>;
  /** Mints a session token directly (as the gateway would for the vendor backend). */
  mint(tenant: keyof typeof TEST_IDS, user: string, role: string, elements: readonly string[], surface?: Surface): Promise<string>;
}

export const ALL_TEST_ELEMENTS = ['halvard.hosts', 'halvard.alerts', 'halvard.users', 'halvard.vulnerabilities', 'facet.approvals', 'facet.audit'] as const;

export async function createTestGateway(opts: { now?: () => number; limits?: GatewayLimits } = {}): Promise<TestGateway> {
  const store = new MemoryStore();
  const kms = LocalFileKms.fromKey(randomBytes(32));
  const pem = generatePem();
  const keys = await loadSigningKeys(pem.privatePem, pem.publicPem);
  await store.putVendor({ id: TEST_IDS.vendor, name: 'Halvard Security' }, hashVendorKey(TEST_VENDOR_KEY));
  await store.putVendor({ id: TEST_IDS.otherVendor, name: 'Other Vendor' }, hashVendorKey(TEST_OTHER_VENDOR_KEY));
  await store.putTenant({ id: TEST_IDS.acme, vendorId: TEST_IDS.vendor, name: 'Acme Bank', dataResidency: 'eu-west', tier: 'enterprise' });
  await store.putTenant({ id: TEST_IDS.borealis, vendorId: TEST_IDS.vendor, name: 'Borealis Credit Union', dataResidency: 'eu-west', tier: 'enterprise' });
  await store.putTenant({ id: TEST_IDS.orion, vendorId: TEST_IDS.otherVendor, name: 'Orion Insurance', dataResidency: 'us-east', tier: 'standard' });
  for (const [tenantId, key] of Object.entries(UPSTREAM_KEYS)) await store.putSecret(tenantId, 'halvard', await encryptSecret(kms, tenantId, 'halvard', key));
  const upstream = fakeHalvard();
  const now = opts.now ?? Date.now;
  const deps: GatewayDeps = {
    store, kms, keys,
    sessions: new MemorySessionState(now),
    rateLimiter: new MemoryRateLimiter(now),
    upstreams: loadUpstreams(ROOT, ['halvard'], { HALVARD_URL: 'http://halvard.test' }),
    allowedOrigins: ['http://elements.test'],
    fetch: upstream.fetch,
    now,
    ...(opts.limits === undefined ? {} : { limits: opts.limits }),
  };
  const vendorOf = (t: keyof typeof TEST_IDS) => (t === 'orion' || t === 'otherVendor' ? TEST_IDS.otherVendor : TEST_IDS.vendor);
  return {
    deps, store, upstream,
    mint: async (tenant, user, role, elements, surface = 'web') =>
      (await issueSession(keys, { vendorId: vendorOf(tenant), tenantId: TEST_IDS[tenant], userId: user, role, elements, surface }, now())).token,
  };
}

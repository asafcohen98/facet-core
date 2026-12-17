import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LocalFileKms, encryptSecret } from '../core/kms';
import { MemoryStore } from '../stores/memory';
import { UpstreamClient, UpstreamError } from './client';
import { upstreams } from './registry';

const T = 'aaaaaaaa-0000-4000-8000-000000000001';
const KEY = 'hv_test_key_for_client';

async function setup(fetchFn: typeof fetch, extra: { maxBytes?: number; timeoutMs?: number; config?: typeof upstreams[keyof typeof upstreams]; secret?: boolean } = {}) {
  const store = new MemoryStore();
  const kms = LocalFileKms.fromKey(randomBytes(32));
  await store.putVendor({ id: 'v0000000-0000-4000-8000-000000000001', name: 'V' }, 'c'.repeat(64));
  await store.putTenant({ id: T, vendorId: 'v0000000-0000-4000-8000-000000000001', name: 'Acme', dataResidency: 'eu-west', tier: 'standard' });
  if (extra.secret !== false) await store.putSecret(T, 'halvard', await encryptSecret(kms, T, 'halvard', KEY));
  return new UpstreamClient({
    config: extra.config ?? upstreams.halvard, baseUrl: 'http://halvard.test/api', store, kms, fetch: fetchFn,
    ...(extra.maxBytes === undefined ? {} : { maxBytes: extra.maxBytes }),
    ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
  });
}

const code = async (p: Promise<unknown>) => {
  const e = await p.catch((x: unknown) => x);
  expect(e).toBeInstanceOf(UpstreamError);
  return (e as UpstreamError).code;
};

describe('upstream client', () => {
  it('sends the decrypted tenant credential upstream and returns only status, body and ETag', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const c = await setup((async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response('{"data":[1]}', { status: 200, headers: { etag: '"v1"', 'set-cookie': 'x=1' } });
    }) as typeof fetch);
    const res = await c.call(T, 'get', '/hosts', new URLSearchParams({ limit: '2' }), undefined, '"v0"');
    expect(res).toEqual({ status: 200, body: { data: [1] }, etag: '"v1"' });
    expect(JSON.stringify(res)).not.toContain(KEY);
    expect(seen[0]?.url).toBe('http://halvard.test/api/hosts?limit=2');
    const h = new Headers(seen[0]?.init?.headers);
    expect(h.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(h.get('if-none-match')).toBe('"v0"');
    expect(seen[0]?.init?.redirect).toBe('error');
  });

  it('passes 304 through and drops malformed If-None-Match values', async () => {
    let inm: string | null = 'unset';
    const c = await setup((async (_u: Parameters<typeof fetch>[0], init?: RequestInit) => {
      inm = new Headers(init?.headers).get('if-none-match');
      return new Response(null, { status: 304, headers: { etag: '"v1"' } });
    }) as typeof fetch);
    expect(await c.call(T, 'get', '/hosts', undefined, undefined, 'x\r\ninjected: 1')).toEqual({ status: 304, body: null, etag: '"v1"' });
    expect(inm).toBeNull();
  });

  it('refuses without a stored credential, and for auth types it does not support yet', async () => {
    const ok = (async () => new Response('{}')) as typeof fetch;
    expect(await code((await setup(ok, { secret: false })).call(T, 'get', '/hosts'))).toBe('no_credential');
    expect(await code((await setup(ok, { config: upstreams.wazuh })).call(T, 'get', '/agents'))).toBe('unsupported_auth');
  });

  it('maps timeouts, network failures and redirects to errors', async () => {
    const hang = (async (_u: Parameters<typeof fetch>[0], init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
    })) as typeof fetch;
    expect(await code((await setup(hang, { timeoutMs: 20 })).call(T, 'get', '/hosts'))).toBe('timeout');
    const down = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    expect(await code((await setup(down)).call(T, 'get', '/hosts'))).toBe('unreachable');
  });

  it('refuses non-JSON bodies', async () => {
    const html = (async () => new Response('<html>login</html>', { status: 200 })) as typeof fetch;
    expect(await code((await setup(html)).call(T, 'get', '/hosts'))).toBe('bad_response');
  });

  it('caps the body by declared length and while streaming, without buffering past the cap', async () => {
    const declared = (async () => new Response('{}', { headers: { 'content-length': '999999999' } })) as typeof fetch;
    expect(await code((await setup(declared, { maxBytes: 1024 })).call(T, 'get', '/hosts'))).toBe('too_large');

    let pulled = 0;
    let cancelled = false;
    const endless = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(ctl) { pulled += 1; ctl.enqueue(new Uint8Array(512).fill(0x20)); },
      cancel() { cancelled = true; },
    }))) as typeof fetch;
    expect(await code((await setup(endless, { maxBytes: 4096 })).call(T, 'get', '/hosts'))).toBe('too_large');
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(20);
  });
});

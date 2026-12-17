// Calls an upstream on behalf of one tenant. The tenant's credential is decrypted here, used for
// one request and never returned, logged or sent to the browser (principle 2). Only the response
// status, its JSON body and its ETag go back to the element.
import { decryptSecret, type Kms } from '../core/kms';
import type { GatewayStore } from '../stores/types';
import { SlidingWindowLimiter, UpstreamBusyError } from './limiter';
import type { UpstreamConfig } from './registry';

export interface UpstreamResponse {
  readonly status: number;
  readonly body: unknown;
  readonly etag?: string;
}

export class UpstreamError extends Error {
  constructor(readonly code: 'no_credential' | 'unsupported_auth' | 'busy' | 'timeout' | 'unreachable' | 'bad_response' | 'too_large', message: string) {
    super(message);
  }
}

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

export interface UpstreamClientOptions {
  /** Response size cap in bytes (default 5 MB). */
  readonly maxBytes?: number;
  /** Request timeout in ms (default 10 s). */
  readonly timeoutMs?: number;
  readonly config: UpstreamConfig;
  readonly baseUrl: string;
  readonly store: GatewayStore;
  readonly kms: Kms;
  readonly fetch?: typeof fetch;
}

/** Reads the body as UTF-8, stopping (and cancelling the stream) as soon as it passes `max` bytes. */
async function readCapped(res: Response, max: number): Promise<string> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new UpstreamError('too_large', 'upstream response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class UpstreamClient {
  readonly #limiters = new Map<string, SlidingWindowLimiter>();
  readonly #fetch: typeof fetch;

  constructor(private readonly o: UpstreamClientOptions) {
    this.#fetch = o.fetch ?? fetch;
  }

  /** Per-credential budgets get one limiter per tenant; shared budgets one for all tenants. */
  #limiter(tenantId: string): SlidingWindowLimiter {
    const rl = this.o.config.rateLimit;
    const key = rl.scope === 'per-credential' ? tenantId : '*';
    let l = this.#limiters.get(key);
    if (l === undefined) {
      l = new SlidingWindowLimiter({ upstream: this.o.config.id, limit: rl.limit, windowMs: rl.windowMs });
      this.#limiters.set(key, l);
    }
    return l;
  }

  async #authHeader(tenantId: string): Promise<string> {
    const auth = this.o.config.auth;
    if (auth.type !== 'bearer' && auth.type !== 'token') {
      // Wazuh's login-exchanged JWT arrives with its own milestone; refuse rather than guess.
      throw new UpstreamError('unsupported_auth', `auth type ${auth.type} is not supported yet`);
    }
    const sealed = await this.o.store.getSecret(tenantId, this.o.config.id);
    if (sealed === undefined) throw new UpstreamError('no_credential', 'no credential for this upstream');
    const key = await decryptSecret(this.o.kms, tenantId, this.o.config.id, sealed);
    return `${auth.type === 'bearer' ? 'Bearer' : 'Token'} ${key}`;
  }

  async call(tenantId: string, method: string, path: string, query?: URLSearchParams, body?: unknown, ifNoneMatch?: string): Promise<UpstreamResponse> {
    const url = new URL(this.o.baseUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}${path}`;
    if (query !== undefined) url.search = query.toString();
    const headers: Record<string, string> = { accept: 'application/json', authorization: await this.#authHeader(tenantId) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (ifNoneMatch !== undefined && /^(W\/)?"[^"]{1,200}"$/.test(ifNoneMatch)) headers['if-none-match'] = ifNoneMatch;

    try {
      await this.#limiter(tenantId).acquire();
    } catch (e) {
      if (e instanceof UpstreamBusyError) throw new UpstreamError('busy', 'upstream rate limit reached');
      throw e;
    }
    let res: Response;
    try {
      res = await this.#fetch(url, {
        method: method.toUpperCase(),
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.o.timeoutMs ?? TIMEOUT_MS),
      });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new UpstreamError(timeout ? 'timeout' : 'unreachable', timeout ? 'upstream timed out' : 'upstream unreachable');
    }
    const etag = res.headers.get('etag') ?? undefined;
    if (res.status === 304) return { status: 304, body: null, ...(etag === undefined ? {} : { etag }) };
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > (this.o.maxBytes ?? MAX_BYTES)) throw new UpstreamError('too_large', 'upstream response too large');
    const text = await readCapped(res, this.o.maxBytes ?? MAX_BYTES);
    let parsed: unknown = null;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new UpstreamError('bad_response', 'upstream did not return JSON');
      }
    }
    return { status: res.status, body: parsed, ...(etag === undefined ? {} : { etag }) };
  }

  close(): void {
    for (const l of this.#limiters.values()) l.close();
  }
}

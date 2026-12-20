// The MCP server's side of the gateway. It is the assistant-facing counterpart of a customer backend:
// it holds the vendor key, mints short-lived element sessions on the `mcp` surface for the person the
// MCP client authenticated, and forwards the element app's gateway calls with that session. The app in
// the assistant never sees a token (principle 2); the gateway applies the same render and action
// policy as everywhere else, including surface restrictions (principle 2a).
import { SURFACE } from './catalog';

export interface Identity {
  readonly tenantId: string;
  readonly userId: string;
  readonly role: string;
}

export interface GatewayConfig {
  readonly url: string;
  /** Vendor key that mints element sessions. Never logged, never sent to a client. */
  readonly vendorKey: string;
  /** Elements the minted sessions cover: only those offered to assistants. */
  readonly elements: readonly string[];
  readonly ttlSeconds?: number;
  readonly fetch?: typeof fetch;
  readonly clock?: () => number;
  readonly timeoutMs?: number;
}

export interface ProxyRequest {
  readonly method: 'GET' | 'POST';
  /** Gateway path with query, e.g. `/v1/elements/halvard.alerts`. */
  readonly path: string;
  readonly body?: unknown;
  /** Element version the app is pinned to. */
  readonly pin?: string;
}

export interface ProxyResponse {
  readonly status: number;
  readonly body?: unknown;
}

export class GatewayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const ELEMENT = '[a-z0-9][a-z0-9._-]{0,99}';
const SEGMENT = "[A-Za-z0-9._~%:@!$&'()*+,;=-]+";

/**
 * The gateway calls an element app may make, and nothing else: its render decision and mapping, reads
 * through the policy proxy, actions, and the approvals queue. No sessions, no audit, no export.
 */
const ALLOWED: ReadonlyArray<{ readonly method: 'GET' | 'POST'; readonly path: RegExp }> = [
  { method: 'GET', path: new RegExp(`^/v1/elements/${ELEMENT}(?:/mapping)?$`) },
  { method: 'GET', path: new RegExp(`^/v1/upstreams/[a-z0-9-]{1,64}(?:/${SEGMENT})+(?:\\?[A-Za-z0-9._~%=&+-]{0,1000})?$`) },
  { method: 'POST', path: /^\/v1\/actions$/ },
  { method: 'GET', path: /^\/v1\/approvals(?:\?status=[a-z]{1,20})?$/ },
  { method: 'POST', path: /^\/v1\/approvals\/[A-Za-z0-9-]{1,64}\/(?:approve|reject)$/ },
];

const PIN = /^\d+\.\d+\.\d+$/;

/** Whether an element app may make this call. Dot segments are refused outright. */
export function allowedCall(method: string, path: string): boolean {
  if (path.length > 2048) return false;
  const bare = path.split('?')[0] ?? '';
  for (const s of bare.split('/')) {
    let d: string;
    try {
      d = decodeURIComponent(s);
    } catch {
      return false;
    }
    if (d === '.' || d === '..' || d.includes('/') || d.includes('\\')) return false;
  }
  return ALLOWED.some((a) => a.method === method && a.path.test(path));
}

interface Held {
  readonly token: string;
  readonly expiresAt: number;
}

/** Renew a minute before expiry. */
const MARGIN_MS = 60_000;

export class FacetGateway {
  readonly #cfg: GatewayConfig;
  readonly #fetch: typeof fetch;
  readonly #clock: () => number;
  readonly #sessions = new Map<string, Promise<Held>>();

  constructor(cfg: GatewayConfig) {
    this.#cfg = cfg;
    this.#fetch = cfg.fetch ?? ((...a) => fetch(...a));
    this.#clock = cfg.clock ?? Date.now;
  }

  get url(): string {
    return this.#cfg.url;
  }

  async #mint(who: Identity): Promise<Held> {
    const res = await this.#fetch(`${this.#cfg.url}/v1/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.#cfg.vendorKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: who.tenantId,
        user: { id: who.userId, role: who.role },
        elements: this.#cfg.elements,
        surface: SURFACE,
        ...(this.#cfg.ttlSeconds === undefined ? {} : { ttlSeconds: this.#cfg.ttlSeconds }),
      }),
      signal: AbortSignal.timeout(this.#cfg.timeoutMs ?? 5000),
    });
    const body = (await res.json().catch(() => ({}))) as { token?: unknown; expiresAt?: unknown };
    if (res.status !== 201 || typeof body.token !== 'string' || typeof body.expiresAt !== 'string') {
      throw new GatewayError(502, 'no_session', 'The gateway refused an element session.');
    }
    return { token: body.token, expiresAt: Date.parse(body.expiresAt) };
  }

  /** The person's element session, minted on first use and renewed before it expires. */
  async #session(who: Identity): Promise<string> {
    const key = JSON.stringify([who.tenantId, who.userId, who.role]);
    const held = this.#sessions.get(key);
    if (held !== undefined) {
      try {
        const s = await held;
        if (s.expiresAt - this.#clock() > MARGIN_MS) return s.token;
      } catch {
        // fall through and mint again
      }
    }
    const next = this.#mint(who);
    this.#sessions.set(key, next);
    next.catch(() => this.#sessions.delete(key));
    return (await next).token;
  }

  /** Forwards one allowed call with the person's session. Answers with the gateway's status and JSON body. */
  async call(who: Identity, req: ProxyRequest): Promise<ProxyResponse> {
    if (!allowedCall(req.method, req.path)) throw new GatewayError(403, 'not_allowed', 'Element apps cannot make this call.');
    const token = await this.#session(who);
    const res = await this.#fetch(`${this.#cfg.url}${req.path}`, {
      method: req.method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(req.pin !== undefined && PIN.test(req.pin) ? { 'facet-element-version': req.pin } : {}),
        ...(req.method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}),
      signal: AbortSignal.timeout(this.#cfg.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    let body: unknown;
    try {
      body = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = undefined;
    }
    return { status: res.status, ...(body === undefined ? {} : { body }) };
  }
}

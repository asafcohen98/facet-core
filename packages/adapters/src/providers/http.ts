// What the HTTP-based providers share: a strict time limit, an optional HMAC-SHA256 signature of the
// exact body, and a JSON answer that must parse. Any failure is thrown, and each provider turns it into
// its own fail-closed answer.
import { createHmac } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-cordon-signature';

/** `sha256=<hex>` of the body with the shared secret, as the receiver recomputes it. */
export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export interface PostOptions {
  readonly url: string;
  readonly timeoutMs: number;
  readonly bearer?: string;
  readonly hmacSecret?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

export async function postJson(o: PostOptions, payload: unknown): Promise<unknown> {
  const body = JSON.stringify(payload);
  const res = await (o.fetch ?? fetch)(o.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...o.headers,
      ...(o.bearer === undefined ? {} : { authorization: `Bearer ${o.bearer}` }),
      ...(o.hmacSecret === undefined ? {} : { [SIGNATURE_HEADER]: signBody(o.hmacSecret, body) }),
    },
    body,
    signal: AbortSignal.timeout(o.timeoutMs),
    redirect: 'error',
  });
  if (res.status !== 200) throw new Error(`answered HTTP ${String(res.status)}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error('answer too large');
  return JSON.parse(text) as unknown;
}

export function requireUrl(raw: string, what: string): string {
  const u = new URL(raw);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`${what} must be an http(s) URL`);
  if (u.username !== '' || u.password !== '') throw new Error(`${what} must not carry credentials`);
  return u.href;
}

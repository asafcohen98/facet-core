// Redis: session revocation and rate-limit counters shared by every gateway replica.
import { createClient } from 'redis';
import type { RateLimiter, RateLimitResult } from '../core/ratelimit';
import type { SessionState } from './types';

const make = (url: string) => createClient({ url, socket: { connectTimeout: 5_000, reconnectStrategy: (n: number) => Math.min(n * 200, 3_000) } });
export type RedisClient = ReturnType<typeof make>;
type Client = RedisClient;

export async function connectRedis(url: string): Promise<Client> {
  const client = make(url);
  client.on('error', () => undefined); // reported through readiness, never with the URL (it holds the password)
  await client.connect();
  return client;
}

export class RedisSessionState implements SessionState {
  constructor(private readonly client: Client) {}
  async ping(): Promise<void> {
    await this.client.ping();
  }
  async revoke(jti: string, untilEpochSeconds: number): Promise<void> {
    if (untilEpochSeconds * 1000 <= Date.now()) return;
    await this.client.set(`facet:revoked:${jti}`, '1', { EXAT: untilEpochSeconds });
  }
  async isRevoked(jti: string): Promise<boolean> {
    return (await this.client.exists(`facet:revoked:${jti}`)) === 1;
  }
  async close(): Promise<void> {
    await this.client.close();
  }
}

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly client: Client) {}
  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const k = `facet:rl:${key}`;
    const [count, , ttl] = (await this.client.multi().incr(k).pExpire(k, windowMs, 'NX').pTTL(k).exec()) as unknown as [number, number, number];
    return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetMs: ttl > 0 ? ttl : windowMs };
  }
}

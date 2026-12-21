// Single-use capabilities in Redis. Every action carries a capability that works once; with many proxy
// instances and many clicks a second, checking that in Redis (SET NX with the capability's own expiry)
// is cheaper than a database row per click. Everything else stays in the Store it wraps (Postgres for
// the audit log and approvals). If Redis does not answer, the action is refused, never run twice.
import type { Store } from '@facet/engine';

/** The one command this needs: node-redis' sendCommand, ioredis' call, or any client that sends raw commands. */
export interface RedisCommands {
  sendCommand(args: string[]): Promise<unknown>;
}

export interface RedisCapabilityOptions {
  /** Key prefix. Default `cordon:cap:`. */
  readonly prefix?: string;
  /** Seconds kept past the capability's own expiry, for clock skew between instances. Default 60. */
  readonly graceSeconds?: number;
}

export function withRedisCapabilities(store: Store, redis: RedisCommands, opts: RedisCapabilityOptions = {}): Store {
  const prefix = opts.prefix ?? 'cordon:cap:';
  const grace = opts.graceSeconds ?? 60;
  return {
    ...store,
    async consumeCapability(jti, expiresAt) {
      if (!/^[A-Za-z0-9:_-]{1,200}$/.test(jti)) throw new Error('capability id has unexpected characters');
      // SET key 1 NX EXAT t: only the first caller gets OK; the key disappears once the capability can no longer be used.
      const r = await redis.sendCommand(['SET', `${prefix}${jti}`, '1', 'NX', 'EXAT', String(Math.ceil(expiresAt) + grace)]);
      return r === 'OK';
    },
  };
}

export { createClient } from '@redis/client';

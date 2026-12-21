// The change bus on Postgres LISTEN/NOTIFY: every proxy instance on the same database hears every
// change, so a role taken away or a manifest edited on one instance re-renders screens on all of them.
// NOTIFY delivers only to sessions listening at that moment; an instance that was down simply starts
// from the current state when it comes back.
import { parseChangeEvent, type ChangeBus, type ChangeEvent } from '@facet/engine';
import type { Queryable } from './index';

export const CHANGES_CHANNEL = 'cordon_changes';

/** Something that can LISTEN on a channel: a dedicated pg client, or PGlite's listen(). */
export interface Listener {
  listen(channel: string, onPayload: (payload: string) => void): Promise<() => Promise<void>>;
}

export async function createPostgresChangeBus(db: Queryable, listener: Listener, opts: { channel?: string; onError?: (err: unknown) => void } = {}): Promise<ChangeBus & { close(): Promise<void> }> {
  const channel = opts.channel ?? CHANGES_CHANNEL;
  const subs = new Set<(e: ChangeEvent) => void>();
  const unlisten = await listener.listen(channel, (payload) => {
    const e = parseChangeEvent(payload);
    if (e === undefined) {
      opts.onError?.(new Error('dropped a malformed change notification'));
      return;
    }
    for (const s of subs) s(e);
  });
  return {
    async publish(e) {
      await db.query('SELECT pg_notify($1, $2)', [channel, JSON.stringify(e)]);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    close: unlisten,
  };
}

interface PgNotification { channel: string; payload?: string | undefined }
interface PgClient {
  query(text: string): Promise<unknown>;
  on(event: 'notification', fn: (m: PgNotification) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  release(err?: Error | boolean): void;
}

/**
 * A Listener on a node-postgres Pool. It holds one connection for LISTEN and, if that connection
 * drops, takes a new one after retryMs.
 */
export function pgPoolListener(pool: { connect(): Promise<PgClient> }, opts: { retryMs?: number; onError?: (err: unknown) => void } = {}): Listener {
  const retryMs = opts.retryMs ?? 1000;
  return {
    async listen(channel, onPayload) {
      if (!/^[a-z_][a-z0-9_]{0,62}$/.test(channel)) throw new Error('channel must be a plain lower-case identifier');
      let client: PgClient | undefined;
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const open = async (): Promise<void> => {
        const c = await pool.connect();
        c.on('notification', (m) => { if (m.channel === channel && m.payload !== undefined) onPayload(m.payload); });
        c.on('error', (err) => {
          opts.onError?.(err);
          c.release(err);
          if (client === c) client = undefined;
          if (!closed) timer = setTimeout(() => { void open().catch(opts.onError); }, retryMs);
        });
        await c.query(`LISTEN ${channel}`);
        client = c;
      };
      await open();
      return async () => {
        closed = true;
        if (timer !== undefined) clearTimeout(timer);
        const c = client;
        client = undefined;
        if (c !== undefined) {
          await c.query(`UNLISTEN ${channel}`).catch(() => undefined);
          c.release();
        }
      };
    },
  };
}

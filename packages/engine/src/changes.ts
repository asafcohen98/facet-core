// How changes reach every proxy instance. One proxy hears that a role was taken away or the manifest
// was edited; the bus carries that to the others, so every open screen re-renders, whichever instance
// it is connected to.

/** 'approval': a request was made or decided, so approval lists and the records behind them move. */
export type ChangeReason = 'flags' | 'policy' | 'manifest' | 'approval';

export interface ChangeEvent {
  readonly reason: ChangeReason;
  /** Absent: every tenant. */
  readonly tenantId?: string;
  /** For 'manifest': the hash of the new manifest's snapshot, so other instances can load it. */
  readonly manifestHash?: string;
}

export interface ChangeBus {
  /** Sends the event to every instance on the bus, this one included. */
  publish(e: ChangeEvent): Promise<void>;
  /** Called for every event on the bus, this instance's own included. */
  subscribe(fn: (e: ChangeEvent) => void): () => void;
}

const REASONS: readonly string[] = ['flags', 'policy', 'manifest', 'approval'];
const ID = /^[A-Za-z0-9._:@-]{1,128}$/;
const HASH = /^[a-f0-9]{64}$/;

/** Reads an event that came over the wire; anything malformed is dropped. */
export function parseChangeEvent(raw: unknown): ChangeEvent | undefined {
  let v: unknown = raw;
  if (typeof v === 'string') {
    if (v.length > 1024) return undefined;
    try { v = JSON.parse(v); } catch { return undefined; }
  }
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.reason !== 'string' || !REASONS.includes(o.reason)) return undefined;
  if (o.tenantId !== undefined && (typeof o.tenantId !== 'string' || !ID.test(o.tenantId))) return undefined;
  if (o.manifestHash !== undefined && (typeof o.manifestHash !== 'string' || !HASH.test(o.manifestHash))) return undefined;
  return {
    reason: o.reason as ChangeReason,
    ...(o.tenantId === undefined ? {} : { tenantId: o.tenantId as string }),
    ...(o.manifestHash === undefined ? {} : { manifestHash: o.manifestHash as string }),
  };
}

/** A bus for one instance: events go straight to its own subscribers. */
export function createLocalChangeBus(): ChangeBus {
  const subs = new Set<(e: ChangeEvent) => void>();
  return {
    publish(e) {
      for (const s of subs) s(e);
      return Promise.resolve();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

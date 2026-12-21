// Sends each new activity-log entry to a customer's own collector (a SIEM, a log pipeline), one
// organisation at a time. Each POST is signed (HMAC-SHA256 of the body, `x-cordon-signature:
// sha256=<hex>`) and carries the entry with its place in the chain (seq, prevHash, hash), so the
// receiver can check that nothing is missing or changed. Delivery is best effort with a few retries;
// the export (GET /v1/admin/audit/export) re-syncs a receiver that missed entries.
import { createHmac } from 'node:crypto';
import type { AuditEntry, Store } from '@facet/engine';

export interface AuditWebhookTarget {
  readonly url: string;
  /** At least 32 characters. */
  readonly secret: string;
}

export interface AuditForwarderOptions {
  readonly store: Pick<Store, 'subscribe'>;
  /** Tenant id → where its entries go. */
  readonly targets: Readonly<Record<string, AuditWebhookTarget>>;
  readonly fetch?: typeof fetch;
  readonly onError?: (err: unknown) => void;
  /** Delays before each retry, in ms. Default 1 s, 5 s, 30 s. */
  readonly retryDelaysMs?: readonly number[];
}

/** Starts forwarding; returns a function that stops it. */
export function startAuditForwarder(o: AuditForwarderOptions): () => void {
  const doFetch = o.fetch ?? fetch;
  const delays = o.retryDelaysMs ?? [1000, 5000, 30_000];
  for (const [t, target] of Object.entries(o.targets)) {
    if (!target.url.startsWith('https://') && !target.url.startsWith('http://127.0.0.1') && !target.url.startsWith('http://localhost')) throw new Error(`the audit webhook for ${t} must use https`);
    if (target.secret.length < 32) throw new Error(`the audit webhook secret for ${t} must be at least 32 characters`);
  }
  const send = async (target: AuditWebhookTarget, entry: AuditEntry, attempt: number): Promise<void> => {
    const body = JSON.stringify({ type: 'cordon.audit.entry', entry });
    const signature = createHmac('sha256', target.secret).update(body).digest('hex');
    try {
      const res = await doFetch(target.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', 'x-cordon-signature': `sha256=${signature}`, 'x-cordon-tenant': entry.tenantId, 'x-cordon-seq': String(entry.seq) },
        body,
      });
      if (res.ok) return;
      throw new Error(`the audit webhook for ${entry.tenantId} answered ${String(res.status)}`);
    } catch (e) {
      const wait = delays[attempt];
      if (wait === undefined) {
        o.onError?.(e);
        return;
      }
      await new Promise((r) => setTimeout(r, wait).unref());
      return send(target, entry, attempt + 1);
    }
  };
  // Entries go out in order per organisation: each waits for the one before it.
  const queues = new Map<string, Promise<void>>();
  return o.store.subscribe((entry) => {
    const target = Object.hasOwn(o.targets, entry.tenantId) ? o.targets[entry.tenantId] : undefined;
    if (target === undefined) return;
    const prev = queues.get(entry.tenantId) ?? Promise.resolve();
    queues.set(entry.tenantId, prev.then(() => send(target, entry, 0)));
  });
}

/** CORDON_AUDIT_WEBHOOKS: JSON { "<tenant>": { "url": "https://…", "secret": "…" } }. */
export function auditWebhooksFromEnv(env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, AuditWebhookTarget>> | undefined {
  const text = env.CORDON_AUDIT_WEBHOOKS?.trim();
  if (text === undefined || text === '') return undefined;
  const raw = JSON.parse(text) as Record<string, { url?: unknown; secret?: unknown }>;
  return Object.fromEntries(Object.entries(raw).map(([t, v]) => {
    if (typeof v.url !== 'string' || typeof v.secret !== 'string') throw new Error(`CORDON_AUDIT_WEBHOOKS.${t} needs url and secret`);
    return [t, { url: v.url, secret: v.secret }];
  }));
}

// Sends a check's report to Cordon, where the vendor's staff see it per widget in the console. Needs the
// address of the company's Cordon and a token for someone allowed to ship widgets (cordon:manifest.propose):
// a person's own sign-in, or a service account in CI. The token comes from CORDON_ADMIN_TOKEN, never the
// command line, so it stays out of shell history and CI logs.
import type { InspectReport } from './inspect';

export type PublishResult = { ok: true; hash: string; at: string; passed: boolean } | { ok: false; status: number; error: string };

export async function publishReport(o: {
  readonly cordon: string;
  readonly token: string;
  readonly report: InspectReport;
  readonly source?: string;
  readonly fetch?: typeof fetch;
}): Promise<PublishResult> {
  const url = new URL('/v1/admin/widget-checks', o.cordon);
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    return { ok: false, status: 0, error: `Send the report over https (got ${url.origin}).` };
  }
  const res = await (o.fetch ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${o.token}` },
    body: JSON.stringify({ report: o.report, ...(o.source === undefined ? {} : { source: o.source.slice(0, 120) }) }),
  });
  const body = (await res.json().catch(() => ({}))) as { hash?: string; at?: string; passed?: boolean; error?: string };
  if (res.status !== 201 || body.hash === undefined || body.at === undefined) {
    return { ok: false, status: res.status, error: body.error ?? `Cordon answered ${String(res.status)}.` };
  }
  return { ok: true, hash: body.hash, at: body.at, passed: body.passed === true };
}

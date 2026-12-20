/**
 * The mock's "next release": a scripted contract change used to prove Facet's sync (M4b).
 * Halvard 1.1.0 renames the host field `hostname` to `host_name`, adds a `site` field to hosts and
 * retires the `informational` alert severity (those alerts are now reported as `low`).
 * The store is unchanged; responses are reshaped on the way out, so both releases serve the same data.
 */
import { schemas, type JsonSchema, type SchemaName } from './schemas';

export type Release = 'current' | 'next';
export const RELEASES: Readonly<Record<Release, string>> = { current: '1.0.0', next: '1.1.0' };

export function parseRelease(v: string | undefined): Release {
  if (v === undefined || v === '' || v === 'current') return 'current';
  if (v === 'next') return 'next';
  throw new Error('HALVARD_RELEASE must be current or next');
}

const SITES = ['London HQ', 'Leeds office', 'Frankfurt DC'] as const;
const SITE_FIELD: JsonSchema = { type: 'string', description: 'Office or data centre the host is in.', examples: ['London HQ'] };

function nextSchemas(): Record<SchemaName, JsonSchema> {
  const out = structuredClone(schemas) as Record<SchemaName, JsonSchema>;
  const host = out.Host as { required: string[]; properties: Record<string, unknown> };
  host.required = host.required.map((r) => (r === 'hostname' ? 'host_name' : r)).concat('site');
  host.properties = Object.fromEntries(
    Object.entries(host.properties).flatMap(([k, v]) => (k === 'hostname' ? [['host_name', v]] : k === 'last_seen' ? [[k, v], ['site', SITE_FIELD]] : [[k, v]])),
  );
  const alert = out.Alert as { properties: { severity: { enum: string[] } } };
  alert.properties.severity.enum = alert.properties.severity.enum.filter((v) => v !== 'informational');
  return out;
}

const NEXT = nextSchemas();

export function schemasFor(release: Release): Readonly<Record<SchemaName, JsonSchema>> {
  return release === 'next' ? NEXT : schemas;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deterministic site for a host id. */
function siteOf(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SITES[h % SITES.length] as string;
}

/** Reshapes a response body for the release. Hosts carry `risk_score`; alerts carry `technique`. */
export function toWire(release: Release, body: unknown): unknown {
  if (release === 'current') return body;
  if (Array.isArray(body)) return body.map((x) => toWire(release, x));
  if (!isRecord(body)) return body;
  if ('risk_score' in body && 'hostname' in body) {
    const { hostname, ...rest } = body;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries({ host_name: hostname, ...rest })) out[k] = v;
    out.site = siteOf(String(body.id));
    return out;
  }
  if ('technique' in body && body.severity === 'informational') return { ...body, severity: 'low' };
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, toWire(release, v)]));
}

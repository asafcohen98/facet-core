// Tells, for each API call a lifted widget makes, whether Cordon can answer it: which operation of the
// company's API description it is, and which widget or action of the manifest uses that operation. A call
// that is in neither will fail inside an agent, because Cordon answers only what the manifest maps.
import { isDelegate, loadApiDescription, loadManifest, sampleAnswer } from '@facet/manifest';

export interface CallMapping {
  /** The operationId the call matches in the API description, if any. */
  readonly operationId?: string | undefined;
  /** What in the manifest uses it, such as "widget alerts (list)" or "action alerts.acknowledge_alert". */
  readonly usedBy: readonly string[];
  /** A made-up answer in the operation's shape (its example, else its response schema), for a read with no sample. */
  readonly stand?: unknown;
}

export type ApiMap = (method: string, path: string) => CallMapping;

const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

export function apiMap(openapiText: string, manifestText?: string): ApiMap {
  const spec = loadApiDescription(openapiText).doc as { servers?: { url?: string }[]; paths?: Record<string, Record<string, { operationId?: string }>> };
  let base = '';
  const server = spec.servers?.[0]?.url;
  if (typeof server === 'string') {
    try {
      base = new URL(server, 'https://x.invalid').pathname.replace(/\/$/, '');
    } catch {
      base = '';
    }
  }
  const routes: { method: string; re: RegExp; operationId: string; literal: number }[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const m of METHODS) {
      const op = item[m];
      if (op === undefined || typeof op.operationId !== 'string') continue;
      const pattern = path.split('/').map((seg) => (/^\{[^}]+\}$/.test(seg) ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
      routes.push({ method: m.toUpperCase(), re: new RegExp(`^${pattern}/?$`), operationId: op.operationId, literal: path.split('/').filter((s) => s !== '' && !s.startsWith('{')).length });
    }
  }
  // Prefer the most specific path when two templates match.
  routes.sort((a, b) => b.literal - a.literal);
  const uses = new Map<string, string[]>();
  const use = (op: string, what: string) => uses.set(op, [...(uses.get(op) ?? []), what]);
  if (manifestText !== undefined) {
    const manifest = loadManifest(manifestText);
    for (const [id, w] of Object.entries(manifest.widgets)) {
      use(w.source.op, `widget ${id} (list)`);
      if (w.lookup !== undefined) use(w.lookup.op, `widget ${id} (record)`);
      for (const [aid, a] of Object.entries(w.actions)) {
        use(a.execute.op, `action ${id}.${aid}`);
        for (const r of a.rules) if (isDelegate(r)) use(r.delegate.op, `decision for ${id}.${aid}`);
      }
    }
    for (const [id, c] of Object.entries(manifest.context)) use(c.source.op, `context ${id}`);
  }
  return (method, rawPath) => {
    let path = rawPath.split('?')[0] ?? rawPath;
    if (base !== '' && path.startsWith(`${base}/`)) path = path.slice(base.length);
    const hit = routes.find((r) => r.method === method.toUpperCase() && r.re.test(path));
    if (hit === undefined) return { usedBy: [] };
    const stand = method.toUpperCase() === 'GET' ? sampleAnswer(spec, hit.operationId) : undefined;
    return { operationId: hit.operationId, usedBy: uses.get(hit.operationId) ?? [], ...(stand === undefined ? {} : { stand }) };
  };
}

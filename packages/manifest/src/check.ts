// The contract check: the manifest against the backend's own OpenAPI description. It runs in CI, so a
// backend change that adds a field, renames one or drops an operation fails the build until someone
// decides what Cordon does with it. Cordon never sends an unlisted field either way; the check makes the
// decision explicit: map the new field, or list it as withheld.
import { isDelegate, type Manifest } from './index';

export interface Finding {
  readonly level: 'error' | 'warning';
  /** Where in the manifest, e.g. `widgets.invoices.fields.card_last4`. */
  readonly path: string;
  readonly message: string;
}

type Schema = { $ref?: string; type?: string | string[]; items?: Schema; properties?: Record<string, Schema>; required?: string[] };
interface Operation { parameters?: { name: string; in: string; $ref?: string }[]; requestBody?: { content?: Record<string, { schema?: Schema }> }; responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }
interface OpenApi { paths?: Record<string, Record<string, unknown>>; components?: { schemas?: Record<string, Schema> } }

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

function operations(doc: OpenApi): Map<string, Operation> {
  const out = new Map<string, Operation>();
  for (const item of Object.values(doc.paths ?? {})) {
    for (const m of METHODS) {
      const op = item[m] as (Operation & { operationId?: unknown }) | undefined;
      if (op !== undefined && typeof op.operationId === 'string') out.set(op.operationId, op);
    }
  }
  return out;
}

function resolve(doc: OpenApi, s: Schema | undefined, depth = 0): Schema | undefined {
  if (s?.$ref === undefined || depth > 10) return s;
  const m = /^#\/components\/schemas\/([^/]+)$/.exec(s.$ref);
  return m?.[1] === undefined ? undefined : resolve(doc, doc.components?.schemas?.[m[1]], depth + 1);
}

const json = (c: Record<string, { schema?: Schema }> | undefined) => c?.['application/json']?.schema;

/** The object a read op returns, one record (array items for a list). */
function recordSchema(doc: OpenApi, op: Operation): Schema | undefined {
  const ok = Object.entries(op.responses ?? {}).find(([code]) => /^2\d\d$/.test(code))?.[1];
  const s = resolve(doc, json(ok?.content));
  return s?.type === 'array' ? resolve(doc, s.items) : s;
}

const typeOf = (s: Schema | undefined) => (Array.isArray(s?.type) ? s.type : s?.type === undefined ? [] : [s.type]);

export function checkManifest(manifest: Manifest, openapi: unknown): Finding[] {
  const doc = openapi as OpenApi;
  const ops = operations(doc);
  const out: Finding[] = [];
  const err = (path: string, message: string) => out.push({ level: 'error', path, message });

  const op = (path: string, name: string): Operation | undefined => {
    const o = ops.get(name);
    if (o === undefined) err(path, `${name} is not an operation of the backend (no operationId ${name})`);
    return o;
  };

  for (const [wid, w] of Object.entries(manifest.widgets)) {
    const at = `widgets.${wid}`;
    const source = op(`${at}.source`, w.source.op);
    if (source !== undefined) {
      const names = new Set((source.parameters ?? []).map((p) => p.name));
      for (const p of w.source.params) if (!names.has(p)) err(`${at}.source.params`, `${w.source.op} takes no parameter ${p}`);
      const rec = recordSchema(doc, source);
      const props = rec?.properties;
      if (props === undefined) err(`${at}.source`, `${w.source.op} does not describe the records it returns`);
      else {
        for (const f of Object.keys(w.fields)) if (!Object.hasOwn(props, f)) err(`${at}.fields.${f}`, `${w.source.op} does not return ${f} (renamed or removed?)`);
        for (const f of w.withheld) if (!Object.hasOwn(props, f)) out.push({ level: 'warning', path: `${at}.withheld`, message: `${f} is withheld but ${w.source.op} no longer returns it` });
        if (!Object.hasOwn(props, w.recordId)) err(`${at}.recordId`, `${w.source.op} does not return ${w.recordId}`);
        const known = new Set([...Object.keys(w.fields), ...w.withheld, w.recordId]);
        for (const f of Object.keys(props)) {
          if (!known.has(f)) err(`${at}.fields`, `${w.source.op} returns ${f}, which the manifest neither maps nor withholds: decide who may see it`);
        }
      }
    }
    if (w.lookup !== undefined) op(`${at}.lookup`, w.lookup.op);

    for (const [aid, a] of Object.entries(w.actions)) {
      const aat = `${at}.actions.${aid}`;
      const exec = op(`${aat}.execute`, a.execute.op);
      if (exec !== undefined) {
        const body = resolve(doc, json(exec.requestBody?.content));
        const props = body?.properties ?? {};
        for (const [name, spec] of Object.entries(a.input)) {
          const p = props[name];
          if (p === undefined) err(`${aat}.input.${name}`, `${a.execute.op} does not accept ${name}`);
          else {
            const t = typeOf(resolve(doc, p));
            const ok = spec.type === 'number' ? t.some((x) => x === 'number' || x === 'integer') : t.includes('string');
            if (t.length > 0 && !ok) err(`${aat}.input.${name}`, `${a.execute.op} expects ${name} as ${t.join(' or ')}, the manifest sends a ${spec.type}`);
          }
        }
        for (const r of body?.required ?? []) if (!Object.hasOwn(a.input, r)) err(`${aat}.input`, `${a.execute.op} requires ${r}, which the action never sends`);
      }
      for (const r of a.rules) if (isDelegate(r)) op(`${aat}.rules.${r.id}`, r.delegate.op);
    }
  }
  return out;
}

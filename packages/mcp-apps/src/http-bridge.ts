// Cordon's side of a lifted widget (see @facet/extract). The company's own app, inside the agent, calls
// its own API as it always does; those calls reach Cordon as the facet_http tool. Cordon answers only the
// calls the manifest maps, each through the gates, for the signed-in person:
//   - a widget's list operation  -> the Render Gate, answered in the API's own shape with only the fields
//                                   this person may see (hidden ones absent, masked ones masked);
//   - a widget's record lookup   -> the same record from that render;
//   - an action's operation      -> the Action Gate, with the capability minted for that record at render;
//   - a context entry's read     -> only the fields the manifest lists, checked and logged (see ContextSpec).
// Any other call gets 404: there is no path from the agent to the API that the manifest does not name.
import type { RestOp } from '@facet/adapters';
import type { UiPayload, UiRow } from '@facet/contract';
import { unflattenFields, type Manifest, type WidgetSpec } from '@facet/manifest';

export const HTTP_TOOL = 'facet_http';

export type HttpTarget =
  | { readonly kind: 'list'; readonly widget: string; readonly params: Record<string, string> }
  | { readonly kind: 'record'; readonly widget: string; readonly recordId: string }
  | { readonly kind: 'action'; readonly widget: string; readonly action: string; readonly recordId: string }
  | { readonly kind: 'context'; readonly key: string; readonly params: Record<string, string> };

export type HttpTargets = (method: string, path: string, open?: string) => HttpTarget | undefined;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What each call of the company's API means in the manifest, from the API's operations. */
export function httpTargets(ops: Readonly<Record<string, RestOp>>, manifest: Manifest): HttpTargets {
  const routes = Object.entries(ops).map(([id, op]) => {
    const segs = op.path.split('/');
    return {
      id,
      method: op.method,
      names: segs.filter((s) => /^\{[^}]+\}$/.test(s)).map((s) => s.slice(1, -1)),
      re: new RegExp(`^${segs.map((s) => (/^\{[^}]+\}$/.test(s) ? '([^/]+)' : escape(s))).join('/')}/?$`),
      literal: segs.filter((s) => s !== '' && !s.startsWith('{')).length,
    };
  });
  // The most specific template wins when two match (/alerts/export over /alerts/{id}).
  routes.sort((a, b) => b.literal - a.literal);
  return (method, rawPath, open) => {
    const [path = '', query = ''] = rawPath.split('?', 2);
    for (const r of routes) {
      if (r.method !== method.toUpperCase()) continue;
      const m = r.re.exec(path);
      if (m === null) continue;
      let values: string[];
      try {
        values = m.slice(1).map((v) => decodeURIComponent(v));
      } catch {
        return undefined;
      }
      const vars = Object.fromEntries(r.names.map((n, i) => [n, values[i] ?? '']));
      const q = new URLSearchParams(query);
      let target: Exclude<HttpTarget, { kind: 'context' }> | undefined;
      widgets: for (const [wid, w] of Object.entries(manifest.widgets)) {
        if (w.source.op === r.id) {
          const params: Record<string, string> = {};
          for (const p of w.source.params) {
            const v = vars[p] ?? q.get(p);
            if (v !== undefined && v !== null) params[p] = v;
          }
          target = { kind: 'list', widget: wid, params };
          break;
        }
        const last = values[values.length - 1];
        if (w.lookup?.op === r.id && last !== undefined) {
          target = { kind: 'record', widget: wid, recordId: last };
          break;
        }
        for (const [aid, a] of Object.entries(w.actions)) {
          if (a.execute.op === r.id && last !== undefined) {
            target = { kind: 'action', widget: wid, action: aid, recordId: last };
            break widgets;
          }
        }
      }
      // A read another widget maps is still readable as context from this page, when the manifest lists it there.
      if (target !== undefined && (open === undefined || target.widget === open)) return target;
      for (const [cid, c] of Object.entries(manifest.context)) {
        if (c.source.op !== r.id || r.method !== 'GET') continue;
        const params: Record<string, string> = {};
        for (const p of c.source.params) {
          const v = vars[p] ?? q.get(p);
          if (v !== undefined && v !== null) params[p] = v;
        }
        return { kind: 'context', key: cid, params };
      }
      return target;
    }
    return undefined;
  };
}

/** Puts a value at a response path: `data` gives `{ data: value }`, `a.b` gives `{ a: { b: value } }`. */
export function wrapAt(path: string | undefined, value: unknown): unknown {
  if (path === undefined) return value;
  return path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
}

/** One row as the company's API shapes a record: its id under the manifest's id field, then the fields shown. */
export function recordOf(w: WidgetSpec, row: UiRow): Record<string, unknown> {
  // Fields inside the record (`address.city`) go back where the API keeps them.
  return { [w.recordId]: row.id, ...unflattenFields(row.values) };
}

/** The list answer in the API's own shape. */
export function listBody(w: WidgetSpec, payload: UiPayload): unknown {
  return wrapAt(w.source.items, payload.kind === 'unavailable' ? [] : payload.rows.map((r) => recordOf(w, r)));
}

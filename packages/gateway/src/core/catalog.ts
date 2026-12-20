// What the gateway lets an element reach on an upstream: exactly the operations in the stored spec,
// grouped into elements (one per resource). URLs are built from the spec's templates, never taken
// from the client, so no path traversal or call outside the spec is possible.
import type { Action, ApiModel, Operation, Resource } from '@facet/spec-parser';

export interface CatalogRead {
  readonly kind: 'read';
  readonly upstream: string;
  readonly element: string;
  readonly resource: Resource;
  readonly operation: Operation;
}

export interface CatalogAction {
  readonly kind: 'action';
  readonly upstream: string;
  readonly element: string;
  readonly resource: Resource;
  readonly action: Action;
}

export class CatalogError extends Error {}

/** A path parameter value: an id, never a path. */
const PARAM_VALUE = /^[A-Za-z0-9._~:@-]{1,200}$/;
const QUERY_VALUE_MAX = 512;

const elementOf = (upstream: string, r: Resource): string => `${upstream}.${r.id}`;

interface CompiledRead extends CatalogRead {
  readonly pattern: RegExp;
  readonly paramNames: readonly string[];
}

export class UpstreamCatalog {
  readonly upstream: string;
  readonly model: ApiModel;
  readonly elements: ReadonlySet<string>;
  readonly #reads: CompiledRead[] = [];
  readonly #actions = new Map<string, CatalogAction>();

  constructor(upstream: string, model: ApiModel) {
    this.upstream = upstream;
    this.model = model;
    const elements = new Set<string>();
    for (const r of model.resources) {
      const element = elementOf(upstream, r);
      elements.add(element);
      for (const op of [r.list, r.detail, r.read]) {
        if (op === undefined || op.method !== 'get') continue;
        const paramNames: string[] = [];
        const source = op.path
          .split('/')
          .map((seg) => {
            const m = /^\{([^}]+)\}$/.exec(seg);
            if (m?.[1] === undefined) return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            paramNames.push(m[1]);
            return '([^/]+)';
          })
          .join('/');
        this.#reads.push({ kind: 'read', upstream, element, resource: r, operation: op, pattern: new RegExp(`^${source}$`), paramNames });
      }
      for (const a of r.actions) this.#actions.set(a.operationId, { kind: 'action', upstream, element, resource: r, action: a });
    }
    // Literal segments beat parameters: /hosts/summary before /hosts/{id}.
    this.#reads.sort((a, b) => b.operation.path.replace(/\{[^}]+\}/g, '').length - a.operation.path.replace(/\{[^}]+\}/g, '').length);
    this.elements = elements;
  }

  /** The resource behind an element, if this upstream serves it. */
  resourceOf(element: string): Resource | undefined {
    return this.model.resources.find((r) => elementOf(this.upstream, r) === element);
  }

  /** The read operation a GET path addresses, with its decoded path parameters. */
  matchRead(path: string): { read: CatalogRead; params: Record<string, string> } | undefined {
    if (path.length > 1024 || path.includes('//')) return undefined;
    for (const r of this.#reads) {
      const m = r.pattern.exec(path);
      if (m === null) continue;
      const params: Record<string, string> = {};
      let ok = true;
      r.paramNames.forEach((name, i) => {
        const raw = m[i + 1] ?? '';
        let value: string;
        try {
          value = decodeURIComponent(raw);
        } catch {
          ok = false;
          return;
        }
        if (!PARAM_VALUE.test(value) || value === '.' || value === '..') ok = false;
        params[name] = value;
      });
      if (!ok) throw new CatalogError('invalid path parameter');
      return { read: r, params };
    }
    return undefined;
  }

  action(operationId: string): CatalogAction | undefined {
    return this.#actions.get(operationId);
  }

  get actions(): readonly CatalogAction[] {
    return [...this.#actions.values()];
  }
}

/** Fills a spec path template. Every parameter must be present and an id-like value. */
export function buildPath(template: string, params: Readonly<Record<string, unknown>>): string {
  const used = new Set<string>();
  const path = template.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const v = params[name];
    if (typeof v !== 'string' && typeof v !== 'number') throw new CatalogError(`missing path parameter ${name}`);
    const s = String(v);
    if (!PARAM_VALUE.test(s) || s === '.' || s === '..') throw new CatalogError(`invalid path parameter ${name}`);
    used.add(name);
    return encodeURIComponent(s);
  });
  for (const k of Object.keys(params)) if (!used.has(k)) throw new CatalogError(`unknown path parameter ${k.slice(0, 40)}`);
  return path;
}

/** Keeps only query parameters the operation declares, as single short strings. */
export function filterQuery(op: Operation, query: Readonly<Record<string, unknown>>): URLSearchParams {
  const allowed = new Set(op.params.filter((p) => p.in === 'query').map((p) => p.name));
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (!allowed.has(k)) continue;
    if (typeof v !== 'string' || v.length > QUERY_VALUE_MAX) throw new CatalogError(`invalid query parameter ${k}`);
    out.set(k, v);
  }
  return out;
}

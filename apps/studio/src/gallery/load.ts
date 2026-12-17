// Reads every page of a list operation from the parsed spec. Generic: the path, the limit parameter and
// the cursor parameter all come from the resource model, not from Halvard-specific code.
import type { Resource } from '@facet/spec-parser';
import { itemsAt } from '@facet/ui';

export type Row = Record<string, unknown>;

/** The next-page cursor a list response carries, wherever the API puts it. */
export function nextCursor(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const b = body as Record<string, unknown>;
  for (const key of ['next_cursor', 'nextCursor', 'next_page_token', 'cursor']) {
    const v = b[key];
    if (typeof v === 'string' && v !== '') return v;
  }
  const meta = b.meta ?? b.pagination;
  return meta === undefined ? undefined : nextCursor(meta);
}

/** URL for one page of a list operation; returns undefined for lists that need path parameters. */
export function listUrl(base: string, resource: Resource, cursor?: string, limit = 200): string | undefined {
  const list = resource.list;
  if (list === undefined || list.path.includes('{')) return undefined;
  const params = new URLSearchParams();
  const p = list.pagination;
  if (p.style === 'cursor') {
    if (p.limitParam !== undefined) params.set(p.limitParam, String(limit));
    if (cursor !== undefined) params.set(p.cursorParam, cursor);
  }
  const q = params.toString();
  return `${base}${list.path}${q === '' ? '' : `?${q}`}`;
}

export interface Loaded {
  readonly rows: Row[];
  /** The body to give ResourceElement: the first page's envelope with every page's items. */
  readonly body: unknown;
  readonly pages: number;
  readonly truncated: boolean;
}

/** Follows cursors up to `maxPages`; anything beyond is reported as truncated, never silently dropped. */
export async function loadAll(
  base: string,
  resource: Resource,
  fetchJson: (url: string) => Promise<unknown>,
  maxPages = 5,
): Promise<Loaded> {
  const list = resource.list;
  if (list === undefined) return { rows: [], body: undefined, pages: 0, truncated: false };
  const rows: Row[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let first: unknown;
  do {
    const url = listUrl(base, resource, cursor);
    if (url === undefined) break;
    const body = await fetchJson(url);
    first ??= body;
    rows.push(...itemsAt(body, list.itemsPath));
    cursor = list.pagination.style === 'cursor' ? nextCursor(body) : undefined;
    pages += 1;
  } while (cursor !== undefined && pages < maxPages);
  return { rows, body: withItems(first, list.itemsPath, rows), pages, truncated: cursor !== undefined };
}

function withItems(body: unknown, path: readonly string[], rows: Row[]): unknown {
  if (path.length === 0) return rows;
  const [head, ...rest] = path;
  if (head === undefined) return rows;
  const obj = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  return { ...obj, [head]: withItems(obj[head], rest, rows) };
}

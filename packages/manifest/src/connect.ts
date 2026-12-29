// Connecting a widget from the console: what the company's API offers that a widget could show (the
// generator's records), and the current rules with one of them added as a draft. The draft keeps the
// generator's safe defaults (sensitive fields masked or hidden, approval for every agent action), and
// like any change it takes effect only once a second admin approves it.
import { parse, parseDocument } from 'yaml';
import { checkManifest, type Finding } from './check';
import { generateManifest, type ReviewItem } from './generate';
import { loadManifest } from './index';

export interface ApiRecord {
  /** The widget id the generator would give it. */
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  /** The operation that reads it. */
  readonly reads: string;
  /** The actions the generator found on one record. */
  readonly actions: readonly string[];
  /** The widget in the current rules that already reads it, if any. */
  readonly inUseAs?: string;
}

interface DraftWidget { title?: string; kind?: string; source?: { op?: string }; actions?: Record<string, unknown> }

function drafted(spec: unknown): { widgets: Record<string, DraftWidget>; review: readonly ReviewItem[] } {
  const g = generateManifest(spec);
  const doc = parse(g.yaml) as { widgets?: Record<string, DraftWidget> } | null;
  return { widgets: doc?.widgets ?? {}, review: g.review };
}

/** What the API offers, record by record, and which of them the current rules already show. */
export function apiRecords(spec: unknown, manifestText: string): ApiRecord[] {
  const current = loadManifest(manifestText);
  const used = new Map(Object.entries(current.widgets).map(([id, w]) => [w.source.op, id]));
  return Object.entries(drafted(spec).widgets).map(([id, w]) => {
    const reads = w.source?.op ?? '';
    const inUse = used.get(reads);
    return { id, title: w.title ?? id, kind: w.kind ?? 'table', reads, actions: Object.keys(w.actions ?? {}), ...(inUse === undefined ? {} : { inUseAs: inUse }) };
  });
}

export interface DraftedChange {
  /** The whole rules file with the widget added, ready to propose. */
  readonly text: string;
  readonly widgetId: string;
  /** What a person must decide about this widget before going live. */
  readonly review: readonly ReviewItem[];
  /** The contract check of the result against the API (empty when it passes). */
  readonly check: readonly Finding[];
}

/** The current rules with the API's `recordId` added as a widget, under a free id. Comments are kept. */
export function addDraftWidget(manifestText: string, spec: unknown, recordId: string): DraftedChange {
  const d = drafted(spec);
  const widget = d.widgets[recordId];
  if (widget === undefined) throw new Error(`the API offers no record called ${recordId}`);
  const doc = parseDocument(manifestText);
  let id = recordId;
  for (let n = 2; doc.hasIn(['widgets', id]); n++) id = `${recordId}_${String(n)}`;
  // Whose records: a widget already reading the same records keeps the same rule; otherwise a person decides it.
  const current = loadManifest(manifestText);
  const source = (widget as { source?: { op?: string } }).source?.op;
  const sibling = Object.entries(current.widgets).find(([, w]) => w.access !== undefined && (w.source.op === source || (w.lookup !== undefined && w.lookup.op === (widget as { lookup?: { op?: string } }).lookup?.op)));
  const access = (widget as { access?: unknown }).access ?? (sibling === undefined ? undefined : JSON.parse(JSON.stringify(sibling[1].access)) as unknown);
  doc.setIn(['widgets', id], doc.createNode(access === undefined ? widget : { ...widget, access }));
  const text = doc.toString();
  const manifest = loadManifest(text);
  const mine = (r: ReviewItem) => r.path.startsWith(`widgets.${recordId}`) || r.message.includes(`${recordId}:`) || r.message.includes(`${recordId}.`);
  const whose: ReviewItem[] = (widget as { access?: unknown }).access !== undefined ? []
    : sibling !== undefined ? [{ path: `widgets.${id}.access`, message: `Whose records: the same rule as ${sibling[0]}, which reads the same records` }]
    : [{ path: `widgets.${id}.access`, message: 'Say which records each person may reach (access: params, match or permission, or enforcedBy: backend); behind a service key the change is refused until you do' }];
  return {
    text, widgetId: id,
    review: [...d.review.filter(mine).map((r) => ({ path: r.path.replace(`widgets.${recordId}`, `widgets.${id}`), message: r.message })), ...whose],
    check: checkManifest(manifest, spec).filter((f) => f.level === 'error'),
  };
}

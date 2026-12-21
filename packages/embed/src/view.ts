// Headless: the company keeps its own components (an AlertsTable, an InvoiceList) in whatever framework
// it uses, and Cordon supplies what they show. A view is one widget for the signed-in person, already
// through the Render Gate: hidden fields are absent, masked values are replaced, and each row lists only
// the actions this person may take. The component draws it its own way and sends clicks back through
// act(). Capability tokens stay inside the view. No framework here: subscribe() follows the store
// contract that Svelte, Vue, Angular signals and React's useSyncExternalStore all accept.
import type { ActionOutcome, UiInput, Value } from '@facet/contract';
import type { CordonClient } from './client';

export interface CordonViewField {
  readonly key: string;
  readonly label: string;
  /** The value is shown as a mask for this person. Hidden fields are not listed at all. */
  readonly masked: boolean;
  readonly format: 'text' | 'currency' | 'date' | 'status';
}

/** An action this person may take on this row: what to label the button and what to ask before it runs. */
export interface CordonViewAction {
  readonly id: string;
  readonly label: string;
  readonly inputs: readonly UiInput[];
  /** Shown before the person confirms, e.g. "Refunds over $500 need a finance manager's approval." */
  readonly notes: readonly string[];
}

export interface CordonViewRow {
  readonly id: string;
  readonly values: Readonly<Record<string, Value>>;
  /** Only the actions this person may take now. An action missing here: hide or disable its button. */
  readonly actions: readonly CordonViewAction[];
}

export type CordonViewState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly title: string; readonly fields: readonly CordonViewField[]; readonly rows: readonly CordonViewRow[]; readonly notices: readonly string[] }
  | { readonly status: 'unavailable'; readonly title: string; readonly reason: string }
  | { readonly status: 'error'; readonly reason: string };

export interface CordonView {
  /** The current state. */
  get(): CordonViewState;
  /** Calls fn now and on every change; returns a function that stops it. The first subscriber starts loading. */
  subscribe(fn: (state: CordonViewState) => void): () => void;
  /** Whether a field is shown to this person at all (hidden ones are left out). */
  has(key: string): boolean;
  /** The action on a row, if this person may take it. */
  action(rowId: string, actionId: string): CordonViewAction | undefined;
  /** Runs an action on a row through Cordon's Action Gate, then loads the view again. */
  act(rowId: string, actionId: string, input?: Record<string, unknown>): Promise<ActionOutcome>;
  refresh(): Promise<void>;
  /** Stops following changes. Also happens when the last subscriber leaves. */
  destroy(): void;
}

export interface CordonViewOptions {
  /** Follow role, policy and flag changes while someone is subscribed. Default true. */
  readonly live?: boolean;
}

export function createCordonView(client: CordonClient, widget: string, params: Record<string, string> = {}, opts: CordonViewOptions = {}): CordonView {
  let state: CordonViewState = { status: 'loading' };
  /** rowId → actionId → capability, from the latest render only (capabilities are single-use). */
  let capabilities = new Map<string, Map<string, string>>();
  const listeners = new Set<(s: CordonViewState) => void>();
  let stopWatching: (() => void) | undefined;
  let generation = 0;

  const set = (next: CordonViewState) => {
    state = next;
    for (const fn of [...listeners]) fn(state);
  };

  const refresh = async () => {
    const mine = ++generation;
    const r = await client.render(widget, params).catch(() => ({ ok: false as const, status: 0, reason: 'Cordon is not reachable.' }));
    if (mine !== generation) return; // a newer load started; keep its answer
    if (!r.ok) return set({ status: 'error', reason: r.reason });
    const p = r.payload;
    if (p.kind === 'unavailable') {
      capabilities = new Map();
      return set({ status: 'unavailable', title: p.title, reason: p.reason });
    }
    capabilities = new Map(p.rows.map((row) => [row.id, new Map(row.actions.map((a) => [a.id, a.capability]))]));
    set({
      status: 'ready',
      title: p.title,
      fields: p.fields.map((f) => ({ key: f.key, label: f.label, masked: f.treatment === 'masked', format: f.format })),
      rows: p.rows.map((row) => ({ id: row.id, values: row.values, actions: row.actions.map((a) => ({ id: a.id, label: a.label, inputs: a.inputs, notes: a.notes })) })),
      notices: p.notices,
    });
  };

  const start = () => {
    void refresh();
    if (opts.live !== false) stopWatching = client.watch(() => void refresh());
  };
  const stop = () => {
    stopWatching?.();
    stopWatching = undefined;
  };

  return {
    get: () => state,
    subscribe(fn) {
      const first = listeners.size === 0;
      listeners.add(fn);
      fn(state);
      if (first) start();
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0) stop();
      };
    },
    has: (key) => state.status === 'ready' && state.fields.some((f) => f.key === key),
    action(rowId, actionId) {
      if (state.status !== 'ready') return undefined;
      return state.rows.find((r) => r.id === rowId)?.actions.find((a) => a.id === actionId);
    },
    async act(rowId, actionId, input = {}) {
      const capability = capabilities.get(rowId)?.get(actionId);
      if (capability === undefined) return { outcome: 'blocked', reason: 'That action is not available to you on this record.', rule: 'view:not-offered' };
      capabilities.get(rowId)?.delete(actionId);
      const outcome = await client.act(capability, input).catch((): ActionOutcome => ({ outcome: 'failed', reason: 'Cordon is not reachable.', rule: 'network' }));
      await refresh();
      return outcome;
    },
    refresh,
    destroy() {
      listeners.clear();
      stop();
    },
  };
}

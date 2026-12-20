// The element core's view: decision → mapping → data → the vendor's component (or Facet's neutral one),
// with component events routed to gateway actions. API text is only ever rendered as React text
// (principle 5); a denied element shows a clear "not available" state and nothing else (principle 2a).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Action, Field, Resource } from '@facet/spec-parser';
import { bindList, bindRecord, readPath, type ComponentMapping } from '../bind';
import { ElementError, itemParam, textInputs, type ApprovalSummary, type ElementClient, type PublishedMapping } from './client';
import type { AllowedDecision, ElementEvent, NeutralKit, VendorBundle } from './types';
import { BASE_CSS } from './styles';

export interface ElementViewProps {
  readonly element: string;
  readonly client: ElementClient;
  readonly host: HTMLElement;
  readonly bundle?: VendorBundle;
  readonly neutral?: NeutralKit;
  /** Which of the element's vendor components to render, when it has several. Default: the first list one. */
  readonly component?: string;
  readonly onEvent?: (e: ElementEvent) => void;
  /** Fixed "now" for relative times (screenshots). */
  readonly now?: number;
  /** Bumped by the host to reload. */
  readonly reloadKey?: number;
  /** List filters by query parameter (only ones the list operation declares are sent). */
  readonly filters?: Readonly<Record<string, string>>;
}

const BUILTIN_APPROVALS = 'facet.approvals';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'denied'; readonly title: string; readonly reason: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'approvals'; readonly approvals: readonly ApprovalSummary[] }
  | {
      readonly kind: 'ready';
      readonly decision: AllowedDecision;
      readonly resource: Resource;
      readonly upstream: string;
      readonly body: unknown;
      readonly vendor?: { readonly mapping: ComponentMapping; readonly published: PublishedMapping };
    };

interface Pending {
  readonly action: Action;
  readonly params: Record<string, string>;
  readonly subject?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function itemsAt(body: unknown, path: readonly string[]): Record<string, unknown>[] {
  let cur = body;
  for (const k of path) cur = isRecord(cur) && Object.hasOwn(cur, k) ? cur[k] : undefined;
  return Array.isArray(cur) ? cur.filter(isRecord) : [];
}

function pickMapping(published: PublishedMapping, wanted: string | undefined): ComponentMapping | undefined {
  if (wanted !== undefined) return published.mappings.find((m) => m.component === wanted);
  return published.mappings.find((m) => m.mode === 'list') ?? published.mappings[0];
}

function NotAvailableView({ title, reason, neutral }: { title: string; reason: string; neutral: NeutralKit | undefined }): ReactNode {
  if (neutral?.NotAvailable) return neutral.NotAvailable({ title, reason });
  return (
    <div className="facet-not-available" role="status" data-facet-state="not-available">
      <strong>{title}</strong>
      <p>{reason}</p>
    </div>
  );
}

export function ElementView({ element, client, host, bundle, neutral, component, onEvent, now, reloadKey = 0, filters }: ElementViewProps): ReactNode {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState<Pending | undefined>();
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const emit = useCallback((e: ElementEvent) => onEvent?.(e), [onEvent]);
  const filterKey = JSON.stringify(filters ?? {});

  useEffect(() => {
    let live = true;
    (async () => {
      if (element === BUILTIN_APPROVALS) {
        const approvals = await client.approvals();
        if (live) setState({ kind: 'approvals', approvals });
        emit({ type: 'ready', element, renderer: 'neutral' });
        return;
      }
      const d = await client.decision(element);
      if (d.decision === 'deny') {
        if (live) setState({ kind: 'denied', title: 'Not available', reason: d.reason });
        emit({ type: 'not-available', element, reason: d.reason });
        return;
      }
      if (d.resource === undefined || d.upstream === undefined) throw new ElementError(500, 'no_resource', 'This element has nothing to show.');
      const published = bundle === undefined ? undefined : await client.mapping(element);
      const mapping = published === undefined ? undefined : pickMapping(published, component);
      const body = await client.list(d.upstream, d.resource, d.maxRows ?? 100, JSON.parse(filterKey) as Record<string, string>);
      if (!live) return;
      setState({ kind: 'ready', decision: d, resource: d.resource, upstream: d.upstream, body, ...(published && mapping ? { vendor: { mapping, published } } : {}) });
      emit({ type: 'ready', element, ...(published ? { version: published.version } : {}), renderer: published && mapping ? 'vendor' : 'neutral' });
    })().catch((e: unknown) => {
      if (!live) return;
      // Errors say what happened, never what the data was.
      const message = e instanceof ElementError ? e.message : 'This element could not load.';
      if (e instanceof ElementError && e.status === 403) {
        setState({ kind: 'denied', title: 'Not available', reason: message });
        emit({ type: 'not-available', element, reason: message });
      } else {
        setState({ kind: 'failed', message });
        emit({ type: 'error', element, message });
      }
    });
    return () => {
      live = false;
    };
  }, [element, client, bundle, component, emit, tick, reloadKey, filterKey]);

  const run = useCallback(async (p: Pending, inputs: Record<string, string>) => {
    if (state.kind !== 'ready') return;
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(inputs).filter(([, v]) => v.trim() !== ''));
      const out = await client.act(state.upstream, p.action, p.params, Object.keys(body).length ? body : undefined);
      if (out.decision === 'approval') {
        setNotice({ tone: 'warn', text: `${p.action.label}${p.subject ? ` (${p.subject})` : ''}: sent for approval. ${out.reason}` });
        emit({ type: 'action', element, operationId: p.action.operationId, outcome: 'pending-approval' });
      } else if (out.decision === 'block') {
        setNotice({ tone: 'error', text: `${p.action.label}: not allowed. ${out.reason}` });
        emit({ type: 'action', element, operationId: p.action.operationId, outcome: 'blocked' });
      } else {
        setNotice({ tone: out.ok ? 'ok' : 'error', text: `${p.action.label}${p.subject ? ` (${p.subject})` : ''}: ${out.ok ? 'done' : 'failed'}.` });
        emit({ type: 'action', element, operationId: p.action.operationId, outcome: out.ok ? 'done' : 'failed' });
        setTick((t) => t + 1);
      }
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof ElementError ? e.message : 'The action could not be sent.' });
      emit({ type: 'action', element, operationId: p.action.operationId, outcome: 'failed' });
    } finally {
      setBusy(false);
      setPending(undefined);
    }
  }, [state, client, element, emit]);

  const decideApproval = useCallback(async (id: string, verdict: 'approve' | 'reject') => {
    const operationId = state.kind === 'approvals' ? (state.approvals.find((a) => a.id === id)?.operationId ?? 'approval') : 'approval';
    try {
      await client.decide(id, verdict);
      setNotice({ tone: 'ok', text: verdict === 'approve' ? 'Approved.' : 'Rejected.' });
      // An approved request has run upstream: tell the page, so other elements can refresh.
      emit({ type: 'action', element, operationId, outcome: verdict === 'approve' ? 'done' : 'blocked' });
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof ElementError ? e.message : 'The decision could not be sent.' });
      emit({ type: 'action', element, operationId, outcome: 'failed' });
    }
    setTick((t) => t + 1);
  }, [client, state, element, emit]);

  const vendorView = useMemo(() => {
    if (state.kind !== 'ready' || state.vendor === undefined || bundle === undefined) return undefined;
    const { mapping, published } = state.vendor;
    const release = bundle.releases[published.library.version];
    const Component = release?.components[mapping.component];
    if (release === undefined || Component === undefined) return { missing: `${mapping.component} (${bundle.library} ${published.library.version})` };
    const records = itemsAt(state.body, state.resource.list?.itemsPath ?? []);
    const props: Record<string, unknown> = mapping.mode === 'list' ? bindList(records, mapping) : records[0] ? bindRecord(records[0], mapping) : {};
    const actions = new Map(state.resource.actions.map((a) => [a.operationId, a]));
    const subjectOf = (r: Record<string, unknown> | undefined) => {
      const label = state.resource.listFields?.find((f) => f.kind === 'text' && f.path !== state.resource.idField) ?? state.resource.fields.find((f) => f.kind === 'text');
      const v = r && label ? readPath(r, label.path) : undefined;
      return typeof v === 'string' ? v : undefined;
    };
    for (const ev of mapping.events) {
      const action = actions.get(ev.action);
      if (action === undefined) continue;
      props[ev.event] = (...args: unknown[]) => {
        let record: Record<string, unknown> | undefined;
        if (mapping.mode === 'record') record = records[0];
        else {
          const first = ev.args[0];
          record = first === undefined ? undefined : records.find((r) => readPath(r, first.source) === args[0]);
        }
        const param = itemParam(action);
        const idPath = state.resource.idField ?? ev.args[0]?.source;
        const id = record && idPath ? readPath(record, idPath) : undefined;
        if (param !== undefined && (typeof id !== 'string' && typeof id !== 'number')) return;
        const subject = subjectOf(record);
        setNotice(undefined);
        setPending({ action, params: param === undefined ? {} : { [param]: String(id) }, ...(subject ? { subject } : {}) });
      };
    }
    if (now !== undefined) props.now = now;
    return { Component, props, css: release.css };
  }, [state, bundle, now]);

  let content: ReactNode;
  let css = '';
  if (state.kind === 'loading') {
    content = <div className="facet-loading" role="status" aria-busy="true">Loading…</div>;
  } else if (state.kind === 'denied') {
    content = <NotAvailableView title={state.title} reason={state.reason} neutral={neutral} />;
    css = neutral?.css ?? '';
  } else if (state.kind === 'failed') {
    content = <div className="facet-error" role="alert">{state.message}</div>;
  } else if (state.kind === 'approvals') {
    css = neutral?.css ?? '';
    content = neutral?.Approvals ? <neutral.Approvals approvals={state.approvals} onDecide={(id, v) => void decideApproval(id, v)} host={host} /> : <div className="facet-error">No approvals view in this bundle.</div>;
  } else if (vendorView && 'missing' in vendorView) {
    content = <div className="facet-error" role="alert">This element needs {vendorView.missing}, which this bundle does not include.</div>;
  } else if (vendorView) {
    const { Component, props } = vendorView;
    css = vendorView.css;
    content = <Component {...props} />;
  } else if (neutral) {
    css = neutral.css;
    const N = neutral.Resource;
    content = (
      <N
        resource={state.resource}
        body={state.body}
        decision={state.decision}
        host={host}
        onAction={(action, record) => {
          const param = itemParam(action);
          const id = record && state.resource.idField ? readPath(record, state.resource.idField) : undefined;
          setNotice(undefined);
          setPending({ action, params: param !== undefined && (typeof id === 'string' || typeof id === 'number') ? { [param]: String(id) } : {} });
        }}
      />
    );
  } else {
    content = <div className="facet-error">No component for this element.</div>;
  }

  const explainOf = (a: Action) => (state.kind === 'ready' ? state.decision.explain?.actions.find((x) => x.operationId === a.operationId) : undefined);

  return (
    <div className="facet-element" data-facet-element={element} data-facet-state={state.kind}>
      <style>{BASE_CSS}</style>
      {css ? <style>{css}</style> : null}
      {notice ? <div className={`facet-notice facet-notice-${notice.tone}`} role="status" data-facet-notice={notice.tone}>{notice.text}</div> : null}
      {content}
      {pending ? <ActionDialog pending={pending} explain={explainOf(pending.action)} busy={busy} onCancel={() => setPending(undefined)} onConfirm={(inputs) => void run(pending, inputs)} /> : null}
    </div>
  );
}

function ActionDialog({ pending, explain, busy, onCancel, onConfirm }: {
  pending: Pending;
  explain: { purpose: string; sideEffects: readonly string[]; blastRadius: string; reversibility: { note?: string | undefined } } | undefined;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (inputs: Record<string, string>) => void;
}): ReactNode {
  const fields: readonly Field[] = textInputs(pending.action);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  // The title is the spec's label for the call that will run, never the component's button text (principle 4).
  return (
    <div className="facet-dialog-backdrop">
      <div className="facet-dialog" role="dialog" aria-modal="true" aria-label={pending.action.label}>
        <h2>{pending.action.label}{pending.subject ? `: ${pending.subject}` : ''}</h2>
        {explain ? (
          <>
            <p>{explain.purpose}</p>
            {explain.sideEffects.length ? <ul>{explain.sideEffects.map((s) => <li key={s}>{s}</li>)}</ul> : null}
            <p className="facet-muted">{explain.blastRadius}{explain.reversibility.note ? ` ${explain.reversibility.note}` : ''}</p>
          </>
        ) : null}
        {fields.map((f) => (
          <label key={f.path} className="facet-field">
            <span>{f.label}{f.required ? '' : ' (optional)'}</span>
            <textarea maxLength={500} value={inputs[f.path] ?? ''} onChange={(e) => setInputs({ ...inputs, [f.path]: e.target.value })} />
          </label>
        ))}
        <div className="facet-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className={pending.action.destructive ? 'facet-danger' : 'facet-primary'} onClick={() => onConfirm(inputs)} disabled={busy || fields.some((f) => f.required && !(inputs[f.path] ?? '').trim())}>
            {pending.action.label}
          </button>
        </div>
      </div>
    </div>
  );
}

// <CordonWidget>: a Cordon widget inside the company's own React app. It renders through the Render
// Gate with the person's token, sends clicks to the Action Gate, renders again after a change, and,
// with `live`, follows role, policy and flag changes without a click.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ActionOutcome, UiPayload } from '@facet/contract';
import { UiPayload as UiPayloadSchema } from '@facet/contract';
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, WidgetView } from '@facet/ui';
import type { CordonActivityEntry, CordonActivityPage, CordonApproval, CordonClient } from './client';
import { APP_LAYOUT, isLayoutSource, type CordonLayout } from './layout';
import { createCordonView, type CordonView, type CordonViewOptions, type CordonViewState } from './view';

export interface CordonWidgetProps {
  readonly client: CordonClient;
  readonly widget: string;
  readonly params?: Record<string, string>;
  /** Follow changes to flags, policy and the manifest while the widget is open. */
  readonly live?: boolean;
  /** Called with each action's outcome (executed, pending approval, blocked, failed). */
  readonly onOutcome?: (outcome: ActionOutcome) => void;
  /** Shown before the first render. */
  readonly loading?: ReactNode;
}

type State = { kind: 'loading' } | { kind: 'ready'; payload: UiPayload } | { kind: 'error'; reason: string };

export function CordonWidget({ client, widget, params, live = false, onOutcome, loading }: CordonWidgetProps) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const key = JSON.stringify(params ?? {});
  const render = useCallback(async () => {
    const r = await client.render(widget, JSON.parse(key) as Record<string, string>).catch((): { ok: false; reason: string } => ({ ok: false, reason: 'Cordon is not reachable.' }));
    setState(r.ok ? { kind: 'ready', payload: r.payload } : { kind: 'error', reason: r.reason });
  }, [client, widget, key]);

  useEffect(() => { void render(); }, [render]);
  useEffect(() => (live ? client.watch(() => void render()) : undefined), [client, live, render]);

  if (state.kind === 'loading') return <>{loading ?? <p role="status" className="text-muted-foreground text-sm">Loading…</p>}</>;
  if (state.kind === 'error') return <p role="alert" className="text-destructive text-sm">{state.reason}</p>;
  return (
    <WidgetView
      payload={state.payload}
      onAct={async (action, input) => {
        const outcome = await client.act(action.capability, input);
        onOutcome?.(outcome);
        return outcome;
      }}
      onChanged={() => void render()}
    />
  );
}

export interface CordonApprovalsProps {
  readonly client: CordonClient;
  /** The signed-in person's user id, to show the requests they made apart from the ones they decide. */
  readonly me?: string | undefined;
  /** Called after each decision, with Cordon's outcome. */
  readonly onOutcome?: (outcome: ActionOutcome) => void;
}

const money = (v: unknown) => (typeof v === 'number' ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v) : undefined);
const what = (a: CordonApproval) => [a.label, money(a.input.amount), 'on', a.recordName ?? a.recordId].filter((x) => x !== undefined).join(' ');
/** "Sam Reyes through Claude": the person's and the agent's names where the token gave them, else their ids. */
const personAndAgent = (p: { readonly userId: string; readonly agent?: string; readonly name?: string; readonly agentName?: string }) =>
  (p.agent === undefined ? (p.name ?? p.userId) : `${p.name ?? p.userId} through ${p.agentName ?? 'an AI assistant'}`);
const who = (a: CordonApproval) => personAndAgent(a.requestedBy);

/**
 * <CordonApprovals>: the requests waiting for this person, inside the company's own app, with Approve and
 * Reject. Also the ones this person asked for that wait on someone else. It follows changes live, so a
 * request made in an AI assistant shows up here without a reload. Shows nothing when nothing waits.
 */
export function CordonApprovals({ client, me, onOutcome }: CordonApprovalsProps) {
  const [list, setList] = useState<readonly CordonApproval[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState<string>();
  const load = useCallback(async () => {
    const r = await client.approvals?.().catch(() => undefined);
    if (r?.ok === true) setList(r.approvals);
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => client.watch(() => void load()), [client, load]);

  const pending = list.filter((a) => a.status === 'pending');
  const mine = pending.filter((a) => a.canDecide);
  const asked = pending.filter((a) => !a.canDecide && a.requestedBy.userId === me);
  if (mine.length === 0 && asked.length === 0 && message === undefined) return null;

  const decide = async (a: CordonApproval, verdict: 'approve' | 'reject') => {
    if (client.decide === undefined) return;
    setBusy(a.id);
    const outcome = await client.decide(a.id, verdict).catch((): ActionOutcome => ({ outcome: 'failed', reason: 'Cordon is not reachable.', rule: 'network' }));
    setBusy(undefined);
    onOutcome?.(outcome);
    const ok = outcome.outcome === 'executed' || (verdict === 'reject' && outcome.rule === 'approval:rejected');
    setMessage({ ok, text: outcome.outcome === 'executed' ? `${what(a)}: approved and done.` : verdict === 'reject' && ok ? `${what(a)}: rejected.` : outcome.reason });
    await load();
  };

  return (
    <section className="grid gap-3 rounded-xl border bg-white p-5" data-testid="cordon-approvals" aria-label="Approvals">
      {mine.length > 0 && <h2 className="text-base font-semibold">Waiting for your approval</h2>}
      {mine.map((a) => (
        <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm" data-testid="cordon-approval">
          <div className="min-w-0">
            <div className="font-medium">{what(a)}</div>
            <div className="text-muted-foreground text-xs">Asked by {who(a)}. {a.reason}</div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy === a.id} onClick={() => void decide(a, 'approve')} data-testid="cordon-approve">Approve</Button>
            <Button size="sm" variant="outline" disabled={busy === a.id} onClick={() => void decide(a, 'reject')} data-testid="cordon-reject">Reject</Button>
          </div>
        </div>
      ))}
      {asked.length > 0 && <h2 className="text-base font-semibold">Your requests</h2>}
      {asked.map((a) => (
        <div key={a.id} className="rounded-md border p-3 text-sm" data-testid="cordon-asked">
          <div className="font-medium">{what(a)}</div>
          <div className="text-muted-foreground text-xs">Waiting for a {a.approvers.map((r) => r.replace(/_/g, ' ')).join(' or ')} to approve. {a.reason}</div>
        </div>
      ))}
      {message !== undefined && <p role="status" className={message.ok ? 'text-sm' : 'text-destructive text-sm'} data-testid="cordon-approval-result">{message.text}</p>}
    </section>
  );
}

export interface CordonActivityProps {
  readonly client: CordonClient;
  /** Shown above the log, e.g. the company's name. */
  readonly title?: string;
}

const RESULT: Record<string, { readonly words: string; readonly variant: 'allow' | 'approval' | 'deny' | 'mono' }> = {
  rendered: { words: 'shown', variant: 'allow' }, executed: { words: 'done', variant: 'allow' }, approved: { words: 'approved', variant: 'allow' },
  pending_approval: { words: 'waiting for approval', variant: 'approval' }, rejected: { words: 'rejected', variant: 'deny' },
  blocked: { words: 'stopped', variant: 'deny' }, refused: { words: 'stopped', variant: 'deny' }, unavailable: { words: 'not shown', variant: 'deny' },
  failed: { words: 'failed', variant: 'deny' }, viewed: { words: 'opened', variant: 'mono' }, updated: { words: 'rules changed', variant: 'approval' },
};
const words = (s: string) => s.replace(/[_-]/g, ' ');
const whatHappened = (e: CordonActivityEntry): string => {
  const on = e.recordId === undefined ? '' : ` on ${e.recordId}`;
  if (e.kind === 'render') return `Opened ${words(e.widget)}`;
  if (e.kind === 'action') return `${words(e.action ?? 'action')}${on}`;
  if (e.kind === 'approval.approve') return `Approved ${words(e.action ?? 'a request')}${on}`;
  if (e.kind === 'approval.reject') return `Rejected ${words(e.action ?? 'a request')}${on}`;
  if (e.kind === 'audit.snapshot.view') return 'Opened what someone saw';
  if (e.kind === 'audit.export') return 'Exported this log';
  return words(e.kind);
};
const whoDid = (e: CordonActivityEntry) => personAndAgent(e.actor);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const inertAct = async (): Promise<ActionOutcome> => ({ outcome: 'blocked', reason: 'This is a saved screen.', rule: 'replay' });

/**
 * <CordonActivity>: the company's own "what they saw" log, inside the company's app, for the person allowed
 * to read it (cordon:audit.read). Each screen can be opened exactly as the person saw it, whether they
 * used the app or an AI assistant; opening one is itself written to the log. Shows nothing to anyone else.
 */
export function CordonActivity({ client, title }: CordonActivityProps) {
  const [page, setPage] = useState<CordonActivityPage>();
  const [older, setOlder] = useState<readonly CordonActivityEntry[]>([]);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<{ entry: CordonActivityEntry; payload: unknown; purged: boolean }>();

  const load = useCallback(async () => {
    const r = await client.activity?.({ limit: 50 }).catch(() => undefined);
    if (r === undefined) return setError('Cordon is not reachable.');
    if (r.ok) { setPage(r.page); setOlder([]); setError(undefined); } else if (r.status === 403 || r.status === 401) setDenied(true); else setError(r.reason);
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => client.watch(() => void load()), [client, load]);

  if (denied || client.activity === undefined) return null;
  const entries = [...(page?.entries ?? []), ...older];
  const next = older.at(-1)?.seq ?? page?.nextBefore;
  const more = async () => {
    if (next === undefined) return;
    const r = await client.activity?.({ before: next, limit: 50 });
    if (r?.ok === true) setOlder((o) => [...o, ...r.page.entries]);
  };
  const open = async (e: CordonActivityEntry) => {
    const r = await client.seen?.(e.seq);
    if (r?.ok === true) setOpened({ entry: r.entry, payload: r.payload, purged: r.purged }); else if (r !== undefined && !r.ok) setError(r.reason);
  };
  const shown = opened === undefined || opened.purged ? undefined : UiPayloadSchema.safeParse(opened.payload);

  return (
    <section className="grid gap-4 rounded-xl border bg-white p-5" data-testid="cordon-activity" aria-label="Activity">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">{title ?? 'Activity'}</h1>
          <p className="text-muted-foreground max-w-[70ch] text-sm">Every screen and action your people had, here or through an AI assistant, as Cordon checked it. Open a screen to see exactly what the person saw.</p>
        </div>
        {page !== undefined && (page.verify.ok
          ? <Badge variant="allow" data-testid="cordon-activity-chain">log verified, {page.verify.count} entries</Badge>
          : <Badge variant="deny" data-testid="cordon-activity-chain">log broken at entry {page.verify.brokenAt}</Badge>)}
      </header>
      {error !== undefined && <p role="alert" className="text-destructive text-sm">{error}</p>}
      {page !== undefined && entries.length === 0 && <p className="text-muted-foreground text-sm">Nothing recorded yet.</p>}
      {entries.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-muted-foreground text-left text-xs">
              <tr><th className="py-2 pr-3 font-normal">When</th><th className="py-2 pr-3 font-normal">Who</th><th className="py-2 pr-3 font-normal">What</th><th className="py-2 pr-3 font-normal">Result</th><th className="py-2" /></tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const r = RESULT[e.outcome] ?? { words: words(e.outcome), variant: 'mono' as const };
                return (
                  <tr key={e.seq} className="border-t align-top" data-testid="cordon-activity-entry">
                    <td className="py-2 pr-3 whitespace-nowrap">{when(e.at)}</td>
                    <td className="py-2 pr-3">{whoDid(e)}</td>
                    <td className="py-2 pr-3">{whatHappened(e)}{e.reason !== undefined && e.outcome !== 'rendered' && <div className="text-muted-foreground text-xs">{e.reason}</div>}</td>
                    <td className="py-2 pr-3"><Badge variant={r.variant}>{r.words}</Badge></td>
                    <td className="py-2 text-right">
                      {e.kind === 'render' && e.snapshot !== undefined && (
                        <Button size="sm" variant="link" className="h-auto p-0" onClick={() => void open(e)} data-testid="cordon-activity-open">What they saw</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {next !== undefined && next > 1 && <Button size="sm" variant="outline" className="justify-self-start" onClick={() => void more()}>Show older</Button>}
      <Dialog open={opened !== undefined} onOpenChange={(o) => { if (!o) setOpened(undefined); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>What {opened === undefined ? '' : whoDid(opened.entry)} saw</DialogTitle>
            <DialogDescription>
              {opened?.purged === true
                ? 'This screen was deleted under the retention policy. The entry is still in the log.'
                : `${opened === undefined ? '' : when(opened.entry.at)}. The screen exactly as it was shown, buttons included. Opening it is now in the log.`}
            </DialogDescription>
          </DialogHeader>
          {shown?.success === true && <div className="max-h-[60vh] overflow-auto rounded-lg border p-2" data-testid="cordon-activity-screen"><WidgetView payload={shown.data} onAct={inertAct} replay /></div>}
          {shown?.success === false && <p className="text-muted-foreground text-sm">This screen was kept in a form this page cannot draw.</p>}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * Headless, for the company's own React components: the widget's rows for this person, already through the
 * Render Gate, and act() to send a click through the Action Gate. The component keeps its own markup and
 * style; it shows a button only when the row lists that action.
 *
 *   const { state, act } = useCordonView(cordon, 'invoices', { customer: 'LUMEN-114' });
 */
export function useCordonView(client: CordonClient, widget: string, params: Record<string, string> = {}, opts: CordonViewOptions = {}): { state: CordonViewState; act: CordonView['act']; has: CordonView['has']; refresh: CordonView['refresh']; view: CordonView } {
  const key = JSON.stringify(params);
  const live = opts.live;
  const view = useMemo(() => createCordonView(client, widget, JSON.parse(key) as Record<string, string>, live === undefined ? {} : { live }), [client, widget, key, live]);
  const state = useSyncExternalStore(view.subscribe, view.get, view.get);
  return { state, act: view.act, has: view.has, refresh: view.refresh, view };
}

const noLayout = () => () => undefined;
/**
 * Where the component is showing: the company's app, or inside an AI agent with the host's width, theme and
 * platform. Use `compact` to show fewer columns in a narrow frame; the same component serves both places.
 */
export function useCordonLayout(client: CordonClient): CordonLayout {
  const source = isLayoutSource(client) ? client : undefined;
  const subscribe = useCallback((fn: () => void) => (source === undefined ? noLayout() : source.onLayout(fn)), [source]);
  const get = useCallback(() => (source === undefined ? APP_LAYOUT : source.layout()), [source]);
  return useSyncExternalStore(subscribe, get, get);
}

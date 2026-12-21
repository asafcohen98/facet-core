// <CordonWidget>: a Cordon widget inside the company's own React app. It renders through the Render
// Gate with the person's token, sends clicks to the Action Gate, renders again after a change, and,
// with `live`, follows role, policy and flag changes without a click.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { ActionOutcome, UiPayload } from '@facet/contract';
import { Button, WidgetView } from '@facet/ui';
import type { CordonApproval, CordonClient } from './client';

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
const who = (a: CordonApproval) => (a.requestedBy.agent === undefined ? a.requestedBy.userId : `${a.requestedBy.userId} through ${a.requestedBy.agent}`);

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

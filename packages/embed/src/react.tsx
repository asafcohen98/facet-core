// <CordonWidget>: a Cordon widget inside the company's own React app. It renders through the Render
// Gate with the person's token, sends clicks to the Action Gate, renders again after a change, and,
// with `live`, follows role, policy and flag changes without a click.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { ActionOutcome, UiPayload } from '@facet/contract';
import { WidgetView } from '@facet/ui';
import type { CordonClient } from './client';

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

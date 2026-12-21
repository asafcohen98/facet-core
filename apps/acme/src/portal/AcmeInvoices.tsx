// Acme's own invoice table: Acme's markup and Acme's words, the way Acme Billing always drew it. Only the
// data source changed: the rows come from Cordon for whoever is signed in, so hidden fields are not there,
// masked ones arrive masked, and the Refund button shows only when Cordon lists it for that row. The click
// goes through Cordon's Action Gate. Nothing here decides who may see or do what.
import { useState } from 'react';
import type { CordonClient, CordonViewAction, CordonViewRow } from '@facet/embed';
import { useCordonLayout, useCordonView } from '@facet/embed/react';
import { Button, Input } from '@facet/ui';

type ActionOutcome = Awaited<ReturnType<CordonClient['act']>>;

/** The columns Acme Billing has always shown, in its order. Cordon decides which of them this person gets. */
/** In a narrow frame (a phone) only the `compact` columns show; inside an AI agent the `siteOnly` ones stay on Acme's site. */
const COLUMNS: readonly { key: string; label: string; money?: boolean; compact?: boolean; siteOnly?: boolean }[] = [
  { key: 'number', label: 'Invoice', compact: true },
  { key: 'issued_on', label: 'Issued' },
  { key: 'amount_paid', label: 'Paid', money: true },
  { key: 'refundable', label: 'Can refund', money: true, compact: true },
  { key: 'status', label: 'Status', compact: true },
  { key: 'contact_email', label: 'Billing contact' },
  { key: 'card_last4', label: 'Card' },
  { key: 'internal_note', label: 'Internal note', siteOnly: true },
];
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const show = (v: unknown, money?: boolean) => (v === null || v === undefined ? '' : money === true && typeof v === 'number' ? usd.format(v) : String(v).replace(/_/g, ' '));

function RefundForm({ row, action, onAct, onClose }: { row: CordonViewRow; action: CordonViewAction; onAct: (input: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    const input = Object.fromEntries(action.inputs.filter((i) => (values[i.name] ?? '') !== '').map((i) => [i.name, i.type === 'number' ? Number(values[i.name]) : values[i.name]]));
    await onAct(input);
    setBusy(false);
  };
  return (
    <div className="grid gap-3 rounded-lg bg-stone-50 dark:bg-muted p-4 text-sm" data-testid="acme-refund-form">
      <div className="font-medium">{action.label} {String(row.values.number ?? '')}</div>
      {action.notes.map((n) => <p key={n} className="text-muted-foreground">{n}</p>)}
      <div className="flex flex-wrap items-end gap-3">
            {action.inputs.map((i) => (
              <label key={i.name} className="grid gap-1">
                <span className="text-muted-foreground text-xs">{i.label}{i.max === undefined ? '' : `, up to ${usd.format(i.max)}`}</span>
                <Input className="w-40 bg-white dark:bg-background" type={i.type === 'number' ? 'number' : 'text'} value={values[i.name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [i.name]: e.target.value }))} aria-label={i.label} />
              </label>
            ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => void send()} data-testid="acme-refund-send">{action.label}</Button>
        <Button size="sm" variant="outline" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

export function AcmeInvoices({ client, customer }: { client: CordonClient; customer: string }) {
  const { state, act, has } = useCordonView(client, 'invoices', { customer });
  const { compact, surface } = useCordonLayout(client);
  const [open, setOpen] = useState<string>();
  const [said, setSaid] = useState<{ ok: boolean; text: string }>();
  const refundOn = async (row: CordonViewRow, input: Record<string, unknown>) => {
    const o: ActionOutcome = await act(row.id, 'refund', input);
    const n = String(row.values.number ?? '');
    setSaid({ ok: o.outcome !== 'blocked' && o.outcome !== 'failed', text: o.outcome === 'executed' ? `Refund on ${n} done.` : o.outcome === 'pending_approval' ? `Refund on ${n} sent for approval. ${o.reason}` : o.reason });
    setOpen(undefined);
  };
  if (state.status === 'loading') return <p className="text-muted-foreground text-sm">Loading invoices…</p>;
  if (state.status === 'error') return <p role="alert" className="text-destructive text-sm">{state.reason}</p>;
  if (state.status === 'unavailable') return <p className="text-muted-foreground text-sm">{state.reason}</p>;
  const cols = COLUMNS.filter((c) => has(c.key) && (compact ? c.compact === true : surface === 'app' || c.siteOnly !== true));
  return (
    <div className={compact ? 'grid gap-3 rounded-xl border bg-card text-card-foreground p-3' : 'grid gap-3 rounded-xl border bg-card text-card-foreground p-5'} data-testid="acme-own-invoices">
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">Invoices</h2>
        <span className="text-muted-foreground text-xs">{state.rows.length} invoices</span>
      </div>
      {said !== undefined && <p role="status" className={said.ok ? 'text-sm' : 'text-destructive text-sm'} data-testid="acme-refund-outcome">{said.text}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground text-left text-xs">
            <tr>{cols.map((c) => <th key={c.key} className="py-2 pr-4 font-normal">{c.label}</th>)}<th /></tr>
          </thead>
          <tbody>
            {state.rows.map((r) => {
              const refund = r.actions.find((a) => a.id === 'refund');
              return [
                <tr key={r.id} className="border-t align-top" data-testid="acme-invoice-row">
                  {cols.map((c) => <td key={c.key} className={c.money === true ? 'py-2 pr-4 tabular-nums' : 'py-2 pr-4'}>{show(r.values[c.key], c.money)}</td>)}
                  <td className="py-2 text-right">
                    {refund !== undefined && <Button size="sm" variant="outline" onClick={() => setOpen(open === r.id ? undefined : r.id)} data-testid="acme-refund">{refund.label}</Button>}
                  </td>
                </tr>,
                open === r.id && refund !== undefined && (
                  <tr key={`${r.id}-form`}><td colSpan={cols.length + 1} className="pb-3"><RefundForm row={r} action={refund} onAct={(input) => refundOn(r, input)} onClose={() => setOpen(undefined)} /></td></tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      {state.notices.map((n) => <p key={n} className="text-muted-foreground text-xs">{n}</p>)}
    </div>
  );
}

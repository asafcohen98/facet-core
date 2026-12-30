// Renders one UiPayload with shadcn/ui: a table or detail card, fields already redacted by the Render
// Gate, and one button per action the payload carries. Clicking opens a confirmation with the action's
// inputs and notes; the caller sends the capability and input to the Action Gate. Values are text.
import { useState } from 'react';
import { CheckCircle2, Clock, LoaderCircle, Lock, ShieldX } from 'lucide-react';
import type { ActionOutcome, UiAction, UiField, UiPayload, Value } from '@facet/contract';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './components/ui/dialog';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { Switch } from './components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './components/ui/table';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatValue(f: UiField, v: Value | undefined): string {
  if (v === undefined || v === null) return '—';
  if (f.treatment === 'masked') return String(v);
  // A field inside the record's lists: one value per item.
  if (Array.isArray(v)) return v.length === 0 ? '—' : v.map((x) => (Array.isArray(x) ? x.join(', ') : x === null ? '—' : String(x))).join(', ');
  if (f.format === 'currency' && typeof v === 'number') return usd.format(v);
  if (f.format === 'status' && typeof v === 'string') return v.replace(/_/g, ' ');
  return String(v);
}

function Cell({ f, v }: { f: UiField; v: Value | undefined }) {
  if (f.treatment === 'masked') {
    return (
      <Badge variant="redacted" title="Masked for your role"><Lock aria-hidden /> redacted</Badge>
    );
  }
  if (f.format === 'status') return <Badge variant="mono">{formatValue(f, v)}</Badge>;
  return <span className={f.format === 'currency' ? 'font-mono tabular-nums' : undefined}>{formatValue(f, v)}</span>;
}

export function OutcomeLine({ outcome }: { outcome: ActionOutcome }) {
  const tone = outcome.outcome === 'executed' ? 'text-allow' : outcome.outcome === 'pending_approval' ? 'text-approval' : 'text-deny';
  const Icon = outcome.outcome === 'executed' ? CheckCircle2 : outcome.outcome === 'pending_approval' ? Clock : ShieldX;
  const title = outcome.outcome === 'executed' ? 'Done' : outcome.outcome === 'pending_approval' ? 'Sent for approval' : outcome.outcome === 'failed' ? 'The service refused' : 'Blocked by Cordon';
  return (
    <div className={`flex items-start gap-2 text-sm ${tone}`} role="status">
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>
        <div className="font-medium">{title}</div>
        <div className="text-muted-foreground">{outcome.reason}</div>
        <code className="text-muted-foreground text-xs">{outcome.rule}</code>
      </div>
    </div>
  );
}

export interface WidgetViewProps {
  readonly payload: UiPayload;
  readonly onAct: (action: UiAction, input: Record<string, unknown>) => Promise<ActionOutcome>;
  /** Called after an action that changed data, so the host can render again. */
  readonly onChanged?: () => void;
  /** Show a saved screen as it was: the same rows and buttons, with the buttons inert. */
  readonly replay?: boolean;
}

export function WidgetView({ payload, onAct, onChanged, replay = false }: WidgetViewProps) {
  const [open, setOpen] = useState<{ action: UiAction; row: string } | undefined>();
  if (payload.kind === 'unavailable') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{payload.title}</CardTitle>
          <CardDescription className="flex items-center gap-2"><ShieldX className="size-4" aria-hidden /> {payload.reason}</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const hasActions = payload.rows.some((r) => r.actions.length > 0);
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle>{payload.title}</CardTitle>
        {payload.notices.length > 0 && (
          <CardDescription className="flex flex-wrap gap-1.5">
            {payload.notices.map((n) => <Badge key={n} variant="outline" className="font-normal">{n}</Badge>)}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              {payload.fields.map((f) => <TableHead key={f.key}>{f.label}</TableHead>)}
              {hasActions && <TableHead className="text-right">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {payload.rows.map((r) => (
              <TableRow key={r.id}>
                {payload.fields.map((f) => <TableCell key={f.key} className="whitespace-nowrap"><Cell f={f} v={r.values[f.key]} /></TableCell>)}
                {hasActions && (
                  <TableCell className="text-right">
                    {r.actions.map((a) => (
                      <Button key={a.id} size="sm" variant="outline" disabled={replay} title={replay ? 'This button was on their screen' : undefined} onClick={() => setOpen({ action: a, row: String(r.values.number ?? r.id) })}>
                        {a.label}
                      </Button>
                    ))}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      {open !== undefined && (
        <ActionDialog action={open.action} subject={open.row} onClose={() => setOpen(undefined)} onAct={onAct} {...(onChanged === undefined ? {} : { onChanged })} />
      )}
    </Card>
  );
}

function ActionDialog({ action, subject, onClose, onAct, onChanged }: { action: UiAction; subject: string; onClose: () => void; onAct: WidgetViewProps['onAct']; onChanged?: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ActionOutcome | undefined>();
  const submit = async () => {
    setBusy(true);
    const input: Record<string, unknown> = {};
    for (const i of action.inputs) {
      const raw = values[i.name];
      if (i.type === 'boolean') { input[i.name] = raw === 'true'; continue; }
      if (raw === undefined || raw === '') continue;
      input[i.name] = i.type === 'number' ? Number(raw) : raw;
    }
    try {
      const o = await onAct(action, input);
      setOutcome(o);
      if (o.outcome === 'executed' || o.outcome === 'pending_approval') onChanged?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{action.label} · {subject}</DialogTitle>
          <DialogDescription>Cordon re-checks your role, the feature flags and the rules on the server when you confirm.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {action.inputs.map((i) => i.type === 'boolean' ? (
            <label key={i.name} className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium">{i.label}</span>
              <Switch checked={values[i.name] === 'true'} onCheckedChange={(c) => setValues((v) => ({ ...v, [i.name]: String(c) }))} aria-label={i.label} />
            </label>
          ) : i.type === 'choice' ? (
            <label key={i.name} className="grid gap-1 text-sm">
              <span className="font-medium">{i.label}</span>
              <NativeSelect value={values[i.name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [i.name]: e.target.value }))} aria-label={i.label}>
                <option value="">{i.required ? 'Choose…' : 'None'}</option>
                {(i.options ?? []).map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
              </NativeSelect>
            </label>
          ) : (
            <label key={i.name} className="grid gap-1 text-sm">
              <span className="font-medium">{i.label}{i.max === undefined ? '' : ` (up to ${i.type === 'number' ? usd.format(i.max) : String(i.max)})`}</span>
              <Input
                type={i.type === 'number' ? 'number' : 'text'}
                inputMode={i.type === 'number' ? 'decimal' : 'text'}
                value={values[i.name] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [i.name]: e.target.value }))}
                {...(i.maxLength === undefined ? {} : { maxLength: i.maxLength })}
                aria-label={i.label}
              />
            </label>
          ))}
          {action.notes.map((n) => <p key={n} className="text-approval text-sm">{n}</p>)}
          {outcome !== undefined && <OutcomeLine outcome={outcome} />}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{outcome === undefined ? 'Cancel' : 'Close'}</Button>
          {outcome === undefined && (
            <Button onClick={() => void submit()} disabled={busy}>
              {busy ? <><LoaderCircle className="animate-spin" /> Cordon is checking…</> : `Confirm ${action.label.toLowerCase()}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

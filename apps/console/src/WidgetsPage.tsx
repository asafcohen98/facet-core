// The Widgets page: for each widget lifted from the vendor's own app, what the extract command's check
// found when it opened the widget as an agent would. What will not work comes first, then what needs a
// look, then what works; then each API call and whether Cordon answers it, each button and what it did,
// and the earlier checks. Checks arrive from `widget:extract --check --publish`, run by a person or CI.
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, RefreshCw, XCircle } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, cn } from '@facet/ui';
import { adminApi, type WidgetCheckReport, type WidgetCheckSummary } from './api';

type Level = WidgetCheckReport['findings'][number]['level'];

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const kib = (b: number) => `${(b / 1024).toFixed(0)} KiB`;
const plural = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;

const COLUMNS: { level: Level; title: string; empty: string; icon: typeof XCircle; tone: string }[] = [
  { level: 'fail', title: 'Will not work in an agent', empty: 'Nothing found.', icon: XCircle, tone: 'text-deny' },
  { level: 'warn', title: 'Needs a look', empty: 'Nothing found.', icon: CircleAlert, tone: 'text-approval' },
  { level: 'ok', title: 'Works', empty: 'Nothing confirmed yet.', icon: CheckCircle2, tone: 'text-allow' },
];

const ANSWER: Record<WidgetCheckReport['calls'][number]['answer'], { label: string; variant: 'allow' | 'approval' | 'deny' }> = {
  sample: { label: 'answered', variant: 'allow' },
  'no-sample': { label: 'mapped, no sample', variant: 'approval' },
  unmapped: { label: 'not mapped', variant: 'deny' },
};

/** The verdict in a few words, for the list and the detail header. */
export function verdict(r: WidgetCheckReport): { text: string; variant: 'allow' | 'deny' } {
  const fails = r.findings.filter((f) => f.level === 'fail').length;
  return r.passed ? { text: 'works in an agent', variant: 'allow' } : { text: `${plural(fails, 'problem')}`, variant: 'deny' };
}

export function WidgetsPage({ token, connect }: { token: () => Promise<string>; /** Connecting a new widget, shown under the header. */ connect?: React.ReactNode }) {
  const [widgets, setWidgets] = useState<WidgetCheckSummary[]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string>();
  const load = useCallback(async () => {
    const r = await adminApi.widgetChecks(await token());
    if (r.ok) {
      setWidgets(r.value.widgets);
      setError(undefined);
      setOpen((o) => (o !== undefined && r.value.widgets.some((w) => w.widget === o) ? o : r.value.widgets[0]?.widget));
    } else setError(r.error);
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  const current = widgets?.find((w) => w.widget === open);

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Widgets</h1>
          <p className="text-muted-foreground max-w-[80ch] text-sm">
            Each widget lifted from your app, opened the way an agent opens it. The check lists what will not work there, what needs a look and what works.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} data-testid="widgets-refresh"><RefreshCw /> Check for new results</Button>
      </header>
      {connect}
      {error !== undefined && <p className="text-deny text-sm">{error}</p>}
      {widgets?.length === 0 && <NoChecks />}
      {widgets !== undefined && widgets.length > 0 && (
        <div className="grid min-w-0 gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <nav aria-label="Widgets" className="grid content-start gap-1" data-testid="widgets-list">
            {widgets.map((w) => {
              const v = verdict(w.latest.report);
              return (
                <button key={w.widget} type="button" onClick={() => setOpen(w.widget)} aria-current={w.widget === open ? 'true' : undefined}
                  data-testid={`widgets-item-${w.widget}`}
                  className={cn('grid gap-1 rounded-md border px-3 py-2 text-left text-sm transition-colors', w.widget === open ? 'bg-muted border-foreground/20' : 'hover:bg-muted/60 border-transparent')}>
                  <span className="font-medium">{w.widget}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant={v.variant}>{v.text}</Badge>
                    <span className="text-muted-foreground text-xs">{when(w.latest.at)}</span>
                  </span>
                </button>
              );
            })}
          </nav>
          {current !== undefined && <WidgetDetail w={current} />}
        </div>
      )}
    </>
  );
}

function NoChecks() {
  return (
    <Card data-testid="widgets-empty">
      <CardHeader>
        <CardTitle>No checks yet</CardTitle>
        <CardDescription>Run the extract command with a check, and send the result here with a token for someone who may change the rules.</CardDescription>
      </CardHeader>
      <CardContent>
        <pre className="bg-muted overflow-x-auto rounded-md p-3 text-xs leading-relaxed">{`CORDON_ADMIN_TOKEN=… pnpm widget:extract --app <your app> \\
  --widget src/Table.tsx#Table --route /teams/1/table --api https://api.example.com \\
  --out dist/cordon/table.html \\
  --check --openapi openapi.yaml --manifest cordon/manifest.yaml \\
  --publish ${location.origin} --source "CI main"`}</pre>
      </CardContent>
    </Card>
  );
}

function WidgetDetail({ w }: { w: WidgetCheckSummary }) {
  const r = w.latest.report;
  const v = verdict(r);
  return (
    <section className="grid min-w-0 content-start gap-5" aria-label={w.widget} data-testid="widgets-detail">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">{w.widget}</h2>
          <Badge variant={v.variant} data-testid="widgets-verdict">{v.text}</Badge>
        </div>
        <p className="text-muted-foreground text-sm">
          Checked {when(w.latest.at)} by {w.latest.by}{w.latest.source === '' ? '' : `, from ${w.latest.source}`}. {kib(r.bytes)}, router: {r.router}.
        </p>
      </div>

      <div className="grid gap-3 xl:grid-cols-3" data-testid="widgets-findings">
        {COLUMNS.map((c) => {
          const items = r.findings.filter((f) => f.level === c.level);
          return (
            <Card key={c.level} data-testid={`widgets-findings-${c.level}`}>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base"><c.icon className={cn('size-4', c.tone)} aria-hidden /> {c.title} <span className="text-muted-foreground font-normal tabular-nums">{items.length}</span></CardTitle>
              </CardHeader>
              <CardContent>
                {items.length === 0 ? <p className="text-muted-foreground text-sm">{c.empty}</p> : (
                  <ul className="grid gap-2 text-sm">
                    {items.map((f, i) => (
                      <li key={i} className="grid gap-0.5">
                        <span className="text-muted-foreground text-xs">{f.area}</span>
                        <span className="break-words">{f.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">API calls</CardTitle>
          <CardDescription>Every call the widget made, and whether Cordon can answer it under your rules.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {r.calls.length === 0 ? <p className="text-muted-foreground text-sm">The widget made no API calls.</p> : (
            <table className="w-full text-sm" data-testid="widgets-calls">
              <thead className="text-muted-foreground text-left text-xs"><tr><th className="py-1 pr-3 font-normal">Call</th><th className="py-1 pr-3 font-normal">Used by</th><th className="py-1 font-normal">Cordon</th></tr></thead>
              <tbody className="divide-y">
                {r.calls.map((c, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-3"><code className="text-xs break-all">{c.call}</code></td>
                    <td className="text-muted-foreground py-2 pr-3">{c.usedBy.length === 0 ? 'nothing in your rules' : c.usedBy.join(', ')}</td>
                    <td className="py-2"><Badge variant={ANSWER[c.answer].variant}>{ANSWER[c.answer].label}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Buttons</CardTitle>
          <CardDescription>What pressing each one did inside the agent's frame.</CardDescription>
        </CardHeader>
        <CardContent>
          {r.buttons.length === 0 ? <p className="text-muted-foreground text-sm">The widget showed no buttons.</p> : (
            <ul className="grid gap-3 text-sm" data-testid="widgets-buttons">
              {r.buttons.map((b, i) => {
                const trouble = [...b.errors, ...b.blocked.map((x) => `Blocked: ${x}`)];
                return (
                  <li key={i} className="grid gap-1">
                    <span className="font-medium">{b.label}</span>
                    <span className="text-muted-foreground">{b.calls.length === 0 ? 'Made no API call.' : b.calls.join(', ')}</span>
                    {trouble.map((t, j) => <span key={j} className="text-deny break-words">{t}</span>)}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {w.history.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Earlier checks</CardTitle></CardHeader>
          <CardContent>
            <ul className="divide-y text-sm" data-testid="widgets-history">
              {w.history.map((h) => (
                <li key={h.hash} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>{when(h.at)} <span className="text-muted-foreground">by {h.by}{h.source === '' ? '' : `, ${h.source}`}</span></span>
                  <Badge variant={h.passed ? 'allow' : 'deny'}>{h.passed ? 'works in an agent' : plural(h.counts.fail, 'problem')}</Badge>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

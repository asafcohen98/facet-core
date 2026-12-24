// The Activity page: every customer's activity log at a glance. Whether it verifies (each entry carries
// the hash of the one before it), how much it holds, and whether it also goes to the customer's own
// collector. Only counts: what people saw and did stays with the customer, in the vendor's own app
// (<CordonActivity>) and their collector.
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge, Button, Card, CardContent } from '@facet/ui';
import { adminApi, type PilotOverview, type StackView } from './api';

type Row = { tenant: string; overview?: PilotOverview; error?: string };

export function ActivityPage({ token, tenants, stack }: { token: () => Promise<string>; tenants: readonly string[]; stack: StackView | undefined }) {
  const [rows, setRows] = useState<Row[]>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const t = await token();
      const out = await Promise.all(tenants.slice(0, 50).map(async (tenant): Promise<Row> => {
        const r = await adminApi.overview(t, tenant);
        return r.ok ? { tenant, overview: r.value } : { tenant, error: r.error };
      }));
      if (live) setRows(out);
    })();
    return () => { live = false; };
  }, [token, tenants, round]);
  const collectors = new Set(stack?.collectors ?? []);
  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Logs</h1>
          <p className="text-muted-foreground max-w-[80ch] text-sm">
            Each customer's activity log: whether it verifies, how much it holds and where else it goes. What people saw and did stays with the customer, in your app and their own collector.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setRound((n) => n + 1)} data-testid="activity-refresh"><RefreshCw /> Check again</Button>
      </header>
      <Card className="min-w-0">
        <CardContent className="overflow-x-auto pt-6">
          <table className="w-full text-sm" data-testid="activity-table">
            <thead className="text-muted-foreground text-left">
              <tr>
                <th className="py-2 pr-3 font-normal">Customer</th><th className="px-3 py-2 font-normal">Log</th><th className="px-3 py-2 text-right font-normal">Entries</th>
                <th className="px-3 py-2 text-right font-normal">Screens</th><th className="px-3 py-2 text-right font-normal">Actions run</th><th className="px-3 py-2 text-right font-normal">Stopped</th>
                <th className="px-3 py-2 text-right font-normal">Approvals</th><th className="px-3 py-2 text-right font-normal">People</th><th className="px-3 py-2 font-normal">Also sent to</th>
              </tr>
            </thead>
            <tbody>
              {rows === undefined && <tr><td colSpan={9} className="text-muted-foreground py-3">Reading each log…</td></tr>}
              {rows?.map(({ tenant, overview: o, error }) => (
                <tr key={tenant} className="border-t" data-testid={`activity-${tenant}`}>
                  <td className="py-2 pr-3 font-medium">{tenant}</td>
                  {o === undefined ? <td colSpan={8} className="text-deny px-3 py-2">{error}</td> : (
                    <>
                      <td className="px-3 py-2">{o.verify.ok ? <Badge variant="allow">verifies</Badge> : <Badge variant="deny">breaks at {String(o.verify.brokenAt)}</Badge>}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.verify.count}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.totals.screens}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.totals.actionsRun}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.totals.blocked}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.totals.approvalsRequested}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.totals.people}</td>
                      <td className="px-3 py-2">{collectors.has(tenant) ? "their collector" : <span className="text-muted-foreground">kept in Cordon</span>}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </>
  );
}

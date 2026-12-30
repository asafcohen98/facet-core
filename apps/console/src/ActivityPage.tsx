// The Activity page: every customer's activity log at a glance. Whether it verifies (each entry carries
// the hash of the one before it), how much it holds, and whether it also goes to the customer's own
// collector. Only counts: what people saw and did stays with the customer, in the vendor's own app
// (<CordonActivity>) and their collector.
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge, Button, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@facet/ui';
import { PageHeader } from './components/page-header';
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
      <PageHeader
        title="Logs"
        description="Each customer's activity log: whether it verifies, how much it holds and where else it goes. What people saw and did stays with the customer, in your app and their own collector."
        actions={<Button variant="outline" size="sm" onClick={() => setRound((n) => n + 1)} data-testid="activity-refresh"><RefreshCw /> Check again</Button>}
      />
      <Card className="min-w-0">
        <CardContent>
          <Table data-testid="activity-table">
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead><TableHead>Log</TableHead><TableHead className="text-right">Entries</TableHead>
                <TableHead className="text-right">Screens</TableHead><TableHead className="text-right">Actions run</TableHead><TableHead className="text-right">Stopped</TableHead>
                <TableHead className="text-right">Approvals</TableHead><TableHead className="text-right">People</TableHead><TableHead>Also sent to</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows === undefined && <TableRow><TableCell colSpan={9} className="text-muted-foreground">Reading each log…</TableCell></TableRow>}
              {rows?.map(({ tenant, overview: o, error }) => (
                <TableRow key={tenant} data-testid={`activity-${tenant}`}>
                  <TableCell className="font-medium">{tenant}</TableCell>
                  {o === undefined ? <TableCell colSpan={8} className="text-deny">{error}</TableCell> : (
                    <>
                      <TableCell>{o.verify.ok ? <Badge variant="allow">verifies</Badge> : <Badge variant="deny">breaks at {String(o.verify.brokenAt)}</Badge>}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.verify.count}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.totals.screens}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.totals.actionsRun}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.totals.blocked}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.totals.approvalsRequested}</TableCell>
                      <TableCell className="text-right tabular-nums">{o.totals.people}</TableCell>
                      <TableCell>{collectors.has(tenant) ? "their collector" : <span className="text-muted-foreground">kept in Cordon</span>}</TableCell>
                    </>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}

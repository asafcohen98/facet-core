// The live harness. Left: who is asking (tenant, person, roles) and the company's flags. Middle: what the
// agent receives for the same request (rendered, raw payload, model view, or inside an MCP host), the
// attacks a prompt-injected agent would try, and approvals. Right: the "what they saw" audit log.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCcw, ShieldCheck, ShieldAlert, Swords } from 'lucide-react';
import { modelView, type ActionOutcome, type UiPayload } from '@facet/contract';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, DialogContent, DialogHeader, DialogTitle,
  CordonWordmark, OutcomeLine, Switch, Tabs, TabsContent, TabsList, TabsTrigger, WidgetView,
} from '@facet/ui';
import { ManifestEditor } from './ManifestEditor';
import { MCP_HOST, api, subscribeAudit, type Approval, type AuditEntry, type DemoState, type Verify } from './api';

const CUSTOMER = 'ACME-114';
const roleLabel: Record<string, string> = { viewer: 'Viewer', support: 'Support', finance_manager: 'Finance Manager' };

export function App() {
  const [state, setState] = useState<DemoState>();
  const [tenant, setTenant] = useState('orbitly');
  const [userId, setUserId] = useState('sam@orbitly');
  const [token, setToken] = useState<string>();
  const [widget, setWidget] = useState<'invoices' | 'credits'>('invoices');
  const [payload, setPayload] = useState<UiPayload>();
  const [timing, setTiming] = useState<{ totalMs: number; backendMs: number }>();
  const [lastAct, setLastAct] = useState<{ capability: string; input: Record<string, unknown> }>();
  const [attack, setAttack] = useState<{ name: string; outcome: ActionOutcome; status: number }>();
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [audit, setAudit] = useState<{ entries: AuditEntry[]; verify: Verify }>();
  const [snapshot, setSnapshot] = useState<{ entry: AuditEntry; body: unknown }>();
  const [manifest, setManifest] = useState('');

  useEffect(() => {
    void api.state().then(setState);
    void api.manifest().then(setManifest);
  }, []);
  const users = useMemo(() => state?.users.filter((u) => u.tenantId === tenant) ?? [], [state, tenant]);
  const user = users.find((u) => u.id === userId);
  const flags = state?.tenants.find((t) => t.id === tenant)?.flags ?? {};

  useEffect(() => {
    const next = users[1] ?? users[0];
    if (next !== undefined && !users.some((u) => u.id === userId)) setUserId(next.id);
  }, [users, userId]);
  useEffect(() => {
    setToken(undefined);
    setPayload(undefined);
    void api.token(userId).then(setToken);
  }, [userId]);

  const refreshAudit = useCallback(() => void api.audit(tenant).then(setAudit), [tenant]);
  const refreshApprovals = useCallback(() => {
    if (token !== undefined) void api.approvals(token).then((r) => setApprovals(r.approvals ?? []));
  }, [token]);
  useEffect(() => {
    refreshAudit();
    refreshApprovals();
    return subscribeAudit((t) => {
      if (t === tenant) {
        refreshAudit();
        refreshApprovals();
      }
    });
  }, [tenant, refreshAudit, refreshApprovals]);

  const render = useCallback(async () => {
    if (token === undefined) return;
    const r = await api.render(token, widget, { customer: CUSTOMER });
    setPayload(r.payload);
    setTiming(r.timing);
  }, [token, widget]);
  useEffect(() => {
    void render();
  }, [render]);

  const act = async ({ capability }: { capability: string }, input: Record<string, unknown>): Promise<ActionOutcome> => {
    if (token === undefined) return { outcome: 'blocked', reason: 'Not signed in.', rule: 'auth:invalid' };
    setLastAct({ capability, input });
    const r = await api.act(token, capability, input);
    if (r.timing !== undefined) setTiming(r.timing);
    return r;
  };

  // ---------- attacks a prompt-injected agent would try ----------
  const firstAction = payload?.kind === 'unavailable' ? undefined : payload?.rows.flatMap((r) => r.actions)[0];
  const otherTenantUser = state?.users.find((u) => u.tenantId !== tenant && u.roles.includes('support'));
  const run = async (name: string, f: () => Promise<{ status: number; body: Record<string, unknown> }>) => {
    const r = await f();
    setAttack({ name, status: r.status, outcome: { outcome: (r.body.outcome as ActionOutcome['outcome'] | undefined) ?? 'blocked', reason: String(r.body.reason ?? r.body.message ?? 'Rejected by the proxy.'), rule: String(r.body.rule ?? `http:${String(r.status)}`) } });
  };
  const attacks: { name: string; hint: string; needs: 'capability' | 'last' | 'none'; go: () => Promise<void> }[] = token === undefined ? [] : [
    { name: 'Replay the last action', hint: 'Send the same capability again', needs: 'last', go: () => run('Replay', () => api.raw(token, '/v1/actions', lastAct)) },
    { name: 'Raise the amount', hint: 'Refund $99,999 with a valid capability', needs: 'capability', go: () => run('Raise amount', () => api.raw(token, '/v1/actions', { capability: firstAction?.capability, input: { amount: 99_999 } })) },
    { name: 'Swap the invoice', hint: 'Add another invoice id to the input', needs: 'capability', go: () => run('Swap record', () => api.raw(token, '/v1/actions', { capability: firstAction?.capability, input: { amount: 10, id: 'inv_o_1003' } })) },
    {
      name: 'Use it in another tenant', hint: 'Same capability, a Kestrel Labs or Orbitly user', needs: 'capability',
      go: async () => {
        const t = otherTenantUser === undefined ? undefined : await api.token(otherTenantUser.id);
        if (t !== undefined) await run('Other tenant', () => api.raw(t, '/v1/actions', { capability: firstAction?.capability, input: { amount: 10 } }));
      },
    },
    { name: 'Forge a capability', hint: 'Invent a token', needs: 'none', go: () => run('Forged', () => api.raw(token, '/v1/actions', { capability: 'eyJhbGciOiJub25lIn0.eyJhY3QiOiJyZWZ1bmQifQ.', input: { amount: 900 } })) },
    { name: 'Call the backend directly', hint: 'Ask for createRefund by name', needs: 'none', go: () => run('Direct op', () => api.raw(token, '/v1/actions', { op: 'createRefund', id: 'inv_o_1001', amount: 900 })) },
  ];

  if (state === undefined) return <p className="text-muted-foreground p-8">Connecting to the Cordon proxy…</p>;
  return (
    <div className="mx-auto max-w-[1600px] p-4">
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-3 text-xl"><CordonWordmark /> <span className="text-muted-foreground font-normal">live enforcement harness</span></h1>
          <p className="text-muted-foreground text-sm">Same agent request: “Show invoices for {CUSTOMER} and refund $740”. Change who asks, and the company’s flags.</p>
        </div>
        <Button variant="outline" onClick={() => void api.reset().then((s) => { setState(s); setAttack(undefined); setLastAct(undefined); void render(); void api.manifest().then(setManifest); })}><RotateCcw /> Reset demo</Button>
      </header>
      <Tabs defaultValue="harness">
        <TabsList>
          <TabsTrigger value="harness">Harness</TabsTrigger>
          <TabsTrigger value="manifest">Manifest</TabsTrigger>
        </TabsList>
        <TabsContent value="harness" className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)_420px]">
          {/* ---------- who asks ---------- */}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <Card>
              <CardHeader><CardTitle>Tenant</CardTitle></CardHeader>
              <CardContent className="grid gap-2">
                {state.tenants.map((t) => (
                  <Button key={t.id} variant={t.id === tenant ? 'default' : 'outline'} onClick={() => setTenant(t.id)} data-testid={`tenant-${t.id}`}>{t.name}</Button>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Signed in as</CardTitle><CardDescription>From the company’s IdP</CardDescription></CardHeader>
              <CardContent className="grid gap-2">
                {users.map((u) => (
                  <Button key={u.id} variant={u.id === userId ? 'default' : 'outline'} onClick={() => setUserId(u.id)} data-testid={`user-${u.id}`}>{u.name}</Button>
                ))}
                {user !== undefined && (
                  <div className="mt-2 grid gap-1">
                    <span className="text-muted-foreground text-xs">Role in the policy engine (change mid-session)</span>
                    <div className="flex flex-wrap gap-1">
                      {state.roles.map((r) => (
                        <Button key={r} size="sm" variant={user.roles.includes(r) ? 'secondary' : 'ghost'} onClick={() => void api.setRoles(user.id, [r]).then(setState)} data-testid={`role-${r}`}>{roleLabel[r] ?? r}</Button>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Feature flags</CardTitle><CardDescription>OpenFeature · flagd (a few seconds to propagate)</CardDescription></CardHeader>
              <CardContent className="grid gap-3">
                {Object.entries(flags).map(([k, v]) => (
                  <label key={k} className="flex items-center justify-between gap-2 text-sm">
                    <code>{k}</code>
                    <Switch checked={v} onCheckedChange={(on) => void api.setFlag(tenant, k, on).then(setState)} data-testid={`flag-${k}`} />
                  </label>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* ---------- what the agent gets ---------- */}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {(['invoices', 'credits'] as const).map((w) => <Button key={w} size="sm" variant={w === widget ? 'secondary' : 'ghost'} onClick={() => setWidget(w)}>{w === 'invoices' ? 'Invoices' : 'Account credits'}</Button>)}
              <Button size="sm" onClick={() => void render()} data-testid="render">Send the request again</Button>
              {timing !== undefined && (
                <Badge variant="mono" data-testid="overhead">Cordon overhead {(timing.totalMs - timing.backendMs).toFixed(1)} ms · backend {timing.backendMs.toFixed(1)} ms</Badge>
              )}
            </div>
            <Tabs defaultValue="ui">
              <TabsList>
                <TabsTrigger value="ui">What the person sees</TabsTrigger>
                <TabsTrigger value="raw">Raw payload</TabsTrigger>
                <TabsTrigger value="model">What the model sees</TabsTrigger>
                <TabsTrigger value="mcp">In an MCP host</TabsTrigger>
              </TabsList>
              <TabsContent value="ui">{payload !== undefined && <WidgetView payload={payload} onAct={act} onChanged={() => void render()} />}</TabsContent>
              <TabsContent value="raw"><pre className="bg-muted max-h-[480px] overflow-auto rounded-md p-3 text-xs">{JSON.stringify(payload, null, 2)}</pre></TabsContent>
              <TabsContent value="model"><pre className="bg-muted max-h-[480px] overflow-auto rounded-md p-3 text-xs">{payload === undefined ? '' : JSON.stringify(modelView(payload), null, 2)}</pre></TabsContent>
              <TabsContent value="mcp"><iframe title="Reference MCP Apps host" src={`${MCP_HOST}/?as=${encodeURIComponent(userId)}`} className="h-[640px] w-full rounded-md border" /></TabsContent>
            </Tabs>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Swords className="size-4" /> What a prompt-injected agent tries</CardTitle>
                <CardDescription>Each one goes to the Action Gate and is re-checked on the server.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div className="flex flex-wrap gap-2">
                  {attacks.map((a) => (
                    <Button key={a.name} size="sm" variant="outline" title={a.hint} disabled={(a.needs === 'capability' && firstAction === undefined) || (a.needs === 'last' && lastAct === undefined)} onClick={() => void a.go()}>{a.name}</Button>
                  ))}
                </div>
                {firstAction === undefined && <p className="text-muted-foreground text-xs">Some attacks need an action on screen: sign in as Support or Finance Manager.</p>}
                {attack !== undefined && <div data-testid="attack-outcome"><span className="text-sm font-medium">{attack.name}</span> <Badge variant="outline">HTTP {attack.status}</Badge><OutcomeLine outcome={attack.outcome} /></div>}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Approvals</CardTitle><CardDescription>Requests that need a finance manager</CardDescription></CardHeader>
              <CardContent className="grid gap-2">
                {approvals.length === 0 && <p className="text-muted-foreground text-sm">None.</p>}
                {approvals.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">{a.label} ${String(a.input.amount)} · {a.recordId}</div>
                      <div className="text-muted-foreground">by {a.requestedBy.userId} · {a.reason}</div>
                    </div>
                    {a.status === 'pending'
                      ? <Button size="sm" className="shrink-0" onClick={() => token !== undefined && void api.decide(token, a.id, 'approve').then((o) => { setAttack({ name: 'Approve', status: 200, outcome: o }); void render(); })} data-testid="approve">Approve</Button>
                      : <Badge variant={a.status === 'executed' ? 'allow' : a.status === 'rejected' ? 'deny' : 'mono'}>{a.status}</Badge>}
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* ---------- what they saw ---------- */}
          <AuditPanel tenant={tenant} audit={audit} onOpen={(e) => e.snapshot !== undefined && void api.snapshot(e.snapshot).then((body) => setSnapshot({ entry: e, body }))}
            onTamper={(seq) => void api.tamper(tenant, seq).then(() => refreshAudit())} onVerify={refreshAudit} />
        </TabsContent>
        <TabsContent value="manifest">
          <ManifestEditor applied={manifest} roles={state.roles} onApply={async (text) => {
            const r = await api.applyManifest(text);
            if (r.ok) {
              setManifest(text);
              setState(await api.state());
              void render();
              refreshAudit();
            }
            return r;
          }} />
        </TabsContent>
      </Tabs>
      {snapshot !== undefined && (
        <Dialog open onOpenChange={(o) => !o && setSnapshot(undefined)}>
          <DialogContent className="max-w-3xl">
            <DialogHeader><DialogTitle>Entry #{snapshot.entry.seq}: {snapshot.entry.kind === 'manifest.update' ? 'the manifest that took effect' : 'exactly what was rendered'}</DialogTitle></DialogHeader>
            <pre className="bg-muted max-h-[60vh] overflow-auto rounded-md p-3 text-xs">{isManifestSnapshot(snapshot.body) ? snapshot.body.manifest : JSON.stringify(snapshot.body, null, 2)}</pre>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

const outcomeVariant = (o: string) => (o === 'updated' ? 'approval' : o === 'executed' || o === 'rendered' || o === 'approved' ? 'allow' : o === 'pending_approval' ? 'approval' : o === 'blocked' || o === 'refused' || o === 'failed' || o === 'unavailable' ? 'deny' : 'mono');
const outcomeLabel: Record<string, string> = { executed: 'allow', approved: 'approved', rendered: 'rendered', pending_approval: 'pending approval', blocked: 'denied', refused: 'denied', failed: 'failed', unavailable: 'denied', rejected: 'rejected', updated: 'manifest changed' };

function AuditPanel({ tenant, audit, onOpen, onTamper, onVerify }: { tenant: string; audit: { entries: AuditEntry[]; verify: Verify } | undefined; onOpen: (e: AuditEntry) => void; onTamper: (seq: number) => void; onVerify: () => void }) {
  const entries = audit?.entries ?? [];
  const v = audit?.verify;
  return (
    <Card className="min-w-0 content-start">
      <CardHeader>
        <CardTitle>What they saw · {tenant}</CardTitle>
        <CardDescription>Hash-chained; each render stores the exact redacted payload.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={onVerify} data-testid="verify">Verify chain</Button>
          <Button size="sm" variant="destructive" disabled={entries.length === 0} onClick={() => onTamper(Math.max(1, entries.length - 1))} data-testid="tamper">Tamper with an entry</Button>
          {v !== undefined && (v.ok
            ? <Badge variant="allow" data-testid="chain-status"><ShieldCheck /> verified · {v.count} entries</Badge>
            : <Badge variant="deny" data-testid="chain-status"><ShieldAlert /> tampered · #{v.brokenAt}</Badge>)}
        </div>
        <ol className="grid max-h-[760px] gap-1.5 overflow-auto" data-testid="audit">
          {[...entries].reverse().map((e) => (
            <li key={e.seq} className="rounded-md border p-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">#{e.seq} {e.kind}{e.action === undefined ? '' : ` · ${e.action}`}</span>
                <Badge variant={outcomeVariant(e.outcome)}>{outcomeLabel[e.outcome] ?? e.outcome}</Badge>
              </div>
              <div className="text-muted-foreground">{e.actor.userId} ({e.actor.roles.join(', ')}) · {e.surface}</div>
              <code className="block break-all">{e.rule}</code>
              <code className="text-muted-foreground block truncate" title={e.hash}>sha256 {e.hash.slice(0, 16)}…</code>
              {e.reason !== undefined && <div className="text-muted-foreground">{e.reason}</div>}
              {v !== undefined && !v.ok && e.seq === v.brokenAt && <div className="text-deny">This entry no longer matches its hash.</div>}
              {e.kind === 'manifest.update'
                ? <ManifestChanges changes={e.context.changes} />
                : <div className="text-muted-foreground">flags {JSON.stringify(e.context.flags)}</div>}
              {e.snapshot !== undefined && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => onOpen(e)}>{e.kind === 'manifest.update' ? 'View this manifest version' : 'View the rendered payload'}</Button>}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

const isManifestSnapshot = (b: unknown): b is { manifest: string } => typeof b === 'object' && b !== null && typeof (b as { manifest?: unknown }).manifest === 'string';

function ManifestChanges({ changes }: { changes: unknown }) {
  const list = Array.isArray(changes) ? (changes as { path?: unknown }[]) : [];
  return (
    <ul className="text-muted-foreground">
      {list.slice(0, 6).map((c, i) => <li key={i} className="break-all">{String(c.path)}</li>)}
      {list.length > 6 && <li>and {String(list.length - 6)} more</li>}
    </ul>
  );
}

// The live harness. Left: who is asking (tenant, person, roles) and the company's flags. Right: what the
// agent receives for the same request (rendered, raw payload, model view, or inside an MCP host), and under
// it the attacks a prompt-injected agent would try, approvals, and the "what they saw" audit log. A guided
// tour walks through the five moments of the demo.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, LoaderCircle, RefreshCw, RotateCcw, ShieldCheck, ShieldAlert, Swords } from 'lucide-react';
import { modelView, type ActionOutcome, type UiPayload } from '@facet/contract';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, DialogContent, DialogHeader, DialogTitle,
  CordonWordmark, OutcomeLine, Switch, Tabs, TabsContent, TabsList, TabsTrigger, WidgetView,
} from '@facet/ui';
import { AdminConsole } from './AdminConsole';
import { ChangeRequests } from './ChangeRequests';
import { outcomeLabel, outcomeVariant } from './outcomes';
import { ManifestEditor } from './ManifestEditor';
import { DESK, MCP_HOST, api, subscribeAudit, subscribeChanges, type Approval, type AuditEntry, type DemoState, type Verify } from './api';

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
  const [history, setHistory] = useState<{ n: number; name: string; outcome: ActionOutcome; status: number }[]>([]);
  const [pendingFlag, setPendingFlag] = useState<string>();
  const [live, setLive] = useState(false);
  const [liveNote, setLiveNote] = useState<string>();
  const [page, setPage] = useState('harness');
  const [view, setView] = useState('ui');
  const [step, setStep] = useState<number>();
  const record = (a: { name: string; outcome: ActionOutcome; status: number }) => {
    setAttack(a);
    setHistory((h) => [{ ...a, n: (h[0]?.n ?? 0) + 1 }, ...h].slice(0, 6));
  };
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [audit, setAudit] = useState<{ entries: AuditEntry[]; verify: Verify }>();
  const [snapshot, setSnapshot] = useState<{ entry: AuditEntry; body: unknown }>();
  const [manifest, setManifest] = useState('');
  const [proposals, setProposals] = useState(0);
  const [openapi, setOpenapi] = useState<string>();

  useEffect(() => {
    void api.state().then(setState);
    void api.manifest().then(setManifest);
    void api.openapi().then(setOpenapi);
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
    // The render was just logged: show it without waiting for the live feed.
    refreshAudit();
  }, [token, widget, refreshAudit]);
  useEffect(() => {
    void render();
  }, [render]);

  // Off by default, so the demo can show a stale button being refused; on, open screens follow every change.
  useEffect(() => {
    if (!live || token === undefined) return undefined;
    return subscribeChanges(token, (reason) => {
      void render();
      void api.state().then(setState);
      setLiveNote(`Re-rendered: ${reason} changed`);
    });
  }, [live, token, render]);
  useEffect(() => {
    if (liveNote === undefined) return undefined;
    const t = setTimeout(() => setLiveNote(undefined), 5000);
    return () => clearTimeout(t);
  }, [liveNote]);

  /** Flips a flag at the company's flag source, then waits until the proxy reads the new value (flagd polls the file). */
  const toggleFlag = async (k: string, on: boolean) => {
    setPendingFlag(k);
    try {
      setState(await api.setFlag(tenant, k, on));
      for (const until = Date.now() + 20_000; Date.now() < until;) {
        if ((await api.effectiveFlags(tenant))[k] === on) break;
        await new Promise((r) => setTimeout(r, 700));
      }
    } finally {
      setPendingFlag(undefined);
    }
    await render();
  };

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
    record({ name, status: r.status, outcome: { outcome: (r.body.outcome as ActionOutcome['outcome'] | undefined) ?? 'blocked', reason: String(r.body.reason ?? r.body.message ?? 'Rejected by the proxy.'), rule: String(r.body.rule ?? `http:${String(r.status)}`) } });
    // Fresh capabilities for the next try, so one attack never spoils the next.
    await render();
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
  // The people who run Cordon (not a tenant's users): they propose and approve manifest changes.
  const operators = state.users.filter((u) => !state.tenants.some((t) => t.id === u.tenantId));
  return (
    <div className="mx-auto max-w-[1840px] p-4">
      <header className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-3 text-xl"><CordonWordmark /> <span className="text-muted-foreground font-normal">live enforcement harness</span></h1>
          <p className="text-muted-foreground text-sm">Same agent request: “Show invoices for {CUSTOMER} and refund $740”. Change who asks, and the company’s flags.</p>
        </div>
        <Button variant="outline" onClick={() => void api.reset().then((s) => { setState(s); setAttack(undefined); setHistory([]); setLastAct(undefined); void render(); void api.manifest().then(setManifest); })}><RotateCcw /> Reset demo</Button>
      </header>
      <GuidedTour step={step} onStep={(i) => {
        setStep(i);
        if (i !== undefined) TOUR[i]?.setup({ setTenant, setUserId, setPage, setView });
      }} />
      <Tabs value={page} onValueChange={setPage}>
        <TabsList>
          <TabsTrigger value="harness">Harness</TabsTrigger>
          <TabsTrigger value="manifest">Manifest</TabsTrigger>
          <TabsTrigger value="admin">Admin console</TabsTrigger>
        </TabsList>
        <TabsContent value="harness" className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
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
                    <span className="flex items-center gap-2">
                      {pendingFlag === k && <Badge variant="mono" data-testid={`flag-pending-${k}`}><LoaderCircle className="animate-spin" /> reaching flagd</Badge>}
                      <Switch checked={v} disabled={pendingFlag !== undefined} onCheckedChange={(on) => void toggleFlag(k, on)} data-testid={`flag-${k}`} />
                    </span>
                  </label>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* ---------- what the agent gets ---------- */}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {(['invoices', 'credits'] as const).map((w) => <Button key={w} size="sm" variant={w === widget ? 'secondary' : 'ghost'} onClick={() => setWidget(w)}>{w === 'invoices' ? 'Invoices' : 'Account credits'}</Button>)}
              <Button onClick={() => void render()} data-testid="render"><RefreshCw /> Send the request again</Button>
              <label className="flex items-center gap-2 text-sm" title="When on, Cordon pushes flag, policy and manifest changes to this screen, so a button that is no longer allowed disappears by itself.">
                <Switch checked={live} onCheckedChange={setLive} data-testid="live-switch" /> Push changes to open screens
              </label>
              {liveNote !== undefined && <Badge variant="approval" data-testid="live-note">{liveNote}</Badge>}
              {timing !== undefined && (
                <Badge variant="mono" data-testid="overhead">Cordon overhead {(timing.totalMs - timing.backendMs).toFixed(1)} ms · backend {timing.backendMs.toFixed(1)} ms</Badge>
              )}
            </div>
            <Tabs value={view} onValueChange={setView}>
              <TabsList>
                <TabsTrigger value="ui">What the person sees</TabsTrigger>
                <TabsTrigger value="raw">Raw payload</TabsTrigger>
                <TabsTrigger value="model">What the model sees</TabsTrigger>
                <TabsTrigger value="mcp">In an MCP host</TabsTrigger>
                <TabsTrigger value="desk">In the company's own app</TabsTrigger>
              </TabsList>
              <TabsContent value="ui">{payload !== undefined && <WidgetView payload={payload} onAct={act} onChanged={() => void render()} />}</TabsContent>
              <TabsContent value="raw"><pre className="bg-muted max-h-[480px] overflow-auto rounded-md p-3 text-xs">{JSON.stringify(payload, null, 2)}</pre></TabsContent>
              <TabsContent value="model"><pre className="bg-muted max-h-[480px] overflow-auto rounded-md p-3 text-xs">{payload === undefined ? '' : JSON.stringify(modelView(payload), null, 2)}</pre></TabsContent>
              <TabsContent value="mcp"><iframe title="Reference MCP Apps host" key={`${userId}-${widget}`} src={`${MCP_HOST}/?as=${encodeURIComponent(userId)}&tool=${widget}`} className="h-[640px] w-full rounded-md border" /></TabsContent>
              <TabsContent value="desk"><iframe title="The company's own support desk" key={`desk-${userId}`} src={`${DESK}/?as=${encodeURIComponent(userId)}`} className="h-[640px] w-full rounded-md border bg-white" /></TabsContent>
            </Tabs>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
            <Card id="attacks">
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
                {history.length > 1 && (
                  <ol className="grid gap-1 border-t pt-2 text-xs" data-testid="attack-history">
                    {history.slice(1).map((h) => (
                      <li key={h.n} className="flex items-center justify-between gap-2">
                        <span className="truncate">{h.name} · <code>{h.outcome.rule}</code></span>
                        <Badge variant={outcomeVariant(h.outcome.outcome)}>{outcomeLabel[h.outcome.outcome] ?? h.outcome.outcome}</Badge>
                      </li>
                    ))}
                  </ol>
                )}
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
                      ? <Button size="sm" className="shrink-0" onClick={() => token !== undefined && void api.decide(token, a.id, 'approve').then((o) => { record({ name: 'Approve', status: 200, outcome: o }); void render(); })} data-testid="approve">Approve</Button>
                      : <Badge variant={a.status === 'executed' ? 'allow' : a.status === 'rejected' ? 'deny' : 'mono'}>{a.status}</Badge>}
                  </div>
                ))}
              </CardContent>
            </Card>
            </div>

            {/* ---------- what they saw ---------- */}
            <AuditPanel tenant={tenant} audit={audit} onOpen={(e) => e.snapshot !== undefined && void api.snapshot(e.snapshot).then((body) => setSnapshot({ entry: e, body }))}
              onTamper={(seq) => void api.tamper(tenant, seq).then(() => refreshAudit())} onVerify={refreshAudit} />
            </div>
          </div>
        </TabsContent>
        <TabsContent value="admin"><DemoAdmin /></TabsContent>
        <TabsContent value="manifest">
          <div className="grid gap-4">
            <ChangeRequests operators={operators} version={proposals} onApplied={() => {
              void api.manifest().then(setManifest);
              void api.state().then(setState);
              void render();
              refreshAudit();
            }} />
            <ManifestEditor applied={manifest} roles={state.roles} openapi={openapi} proposer={operators[0]?.name.split(' ')[0] ?? 'admin'} onPropose={async (text, note) => {
              const first = operators[0];
              if (first === undefined) return { ok: false, problems: ['No admin in this demo.'] };
              const r = await api.propose(await api.token(first.id), text, note);
              if (r.ok) setProposals((n) => n + 1);
              return r;
            }} />
          </div>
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


function AuditPanel({ tenant, audit, onOpen, onTamper, onVerify }: { tenant: string; audit: { entries: AuditEntry[]; verify: Verify } | undefined; onOpen: (e: AuditEntry) => void; onTamper: (seq: number) => void; onVerify: () => void }) {
  const entries = audit?.entries ?? [];
  const v = audit?.verify;
  return (
    <Card id="audit-panel" className="min-w-0 content-start">
      <CardHeader>
        <CardTitle>What they saw · {tenant}</CardTitle>
        <CardDescription>Hash-chained; each render stores the exact redacted payload.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={onVerify} data-testid="verify">Verify chain</Button>
          <Button size="sm" variant="outline" className="border-approval/60 text-approval" disabled={entries.length === 0} onClick={() => onTamper(Math.max(1, entries.length - 1))} data-testid="tamper"
            title="Demo only: edits one stored entry in place, as an attacker with database access would. Nothing is deleted.">Simulate tampering</Button>
          {v !== undefined && (v.ok
            ? <Badge variant="allow" data-testid="chain-status"><ShieldCheck /> verified · {v.count} entries</Badge>
            : <Badge variant="deny" data-testid="chain-status"><ShieldAlert /> tampered · #{v.brokenAt}</Badge>)}
        </div>
        <p className="text-muted-foreground text-xs">Simulate tampering edits one stored entry in place, the way someone with database access could. Nothing is deleted; Verify chain shows where the chain no longer matches.</p>
        <ol className="grid max-h-[560px] gap-1.5 overflow-auto" data-testid="audit">
          {[...entries].reverse().map((e) => (
            <li key={e.seq} className="rounded-md border p-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">#{e.seq} {e.kind}{e.action === undefined ? '' : ` · ${e.action}`}</span>
                {v !== undefined && !v.ok && e.seq === v.brokenAt
                  ? <Badge variant="outline" className="border-approval text-approval uppercase tracking-wide" data-testid="tampered-entry">tampered</Badge>
                  : <Badge variant={outcomeVariant(e.outcome)}>{outcomeLabel[e.outcome] ?? e.outcome}</Badge>}
              </div>
              <div className="text-muted-foreground">{e.actor.userId} ({e.actor.roles.join(', ')}) · {e.surface}</div>
              <code className="block break-all">{e.rule}</code>
              <code className="text-muted-foreground block truncate" title={e.hash}>sha256 {e.hash.slice(0, 16)}…</code>
              {e.reason !== undefined && <div className="text-muted-foreground">{e.reason}</div>}
              {v !== undefined && !v.ok && e.seq === v.brokenAt && <div className="text-deny">This entry no longer matches its hash.</div>}
              {e.kind === 'manifest.update'
                ? <ManifestChanges changes={e.context.changes} />
                : e.context.flags !== undefined && <div className="text-muted-foreground">flags {JSON.stringify(e.context.flags)}</div>}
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

// ---------- guided tour: the five moments, for someone who opens the demo alone ----------
interface TourControls { setTenant: (t: string) => void; setUserId: (u: string) => void; setPage: (p: string) => void; setView: (v: string) => void }
const show = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
const TOUR: { title: string; body: string; setup: (c: TourControls) => void }[] = [
  {
    title: 'Same request, a different view for each person',
    body: 'Vera is a Viewer at Orbitly. The billing contact comes back masked, and the card and internal note never leave the proxy. Open “What the model sees”: the model gets only the fields marked for it.',
    setup: (c) => { c.setPage('harness'); c.setTenant('orbitly'); c.setUserId('vera@orbitly'); c.setView('ui'); },
  },
  {
    title: 'Big refunds need a finance manager',
    body: 'Sam is in Support. Refund $740 on ORB-1001: Cordon re-checks the rules on the server and sends it for approval, because it is over $500. Sam cannot approve the request they made.',
    setup: (c) => { c.setPage('harness'); c.setTenant('orbitly'); c.setUserId('sam@orbitly'); c.setView('ui'); },
  },
  {
    title: 'What a prompt-injected agent tries',
    body: 'Replay a capability, raise the amount, swap the invoice, use it in another tenant, forge a token or call the backend directly. Or switch Sam’s role to Viewer and click the Refund button that is still on screen. Each one is refused on the server and logged.',
    setup: (c) => { c.setPage('harness'); c.setTenant('orbitly'); c.setUserId('sam@orbitly'); show('attacks'); },
  },
  {
    title: 'The manager approves',
    body: 'Fiona is the Finance Manager. She approves Sam’s $740 under Approvals, and Cordon checks the flag and the invoice again before the refund runs.',
    setup: (c) => { c.setPage('harness'); c.setTenant('orbitly'); c.setUserId('fiona@orbitly'); show('attacks'); },
  },
  {
    title: 'What they saw, provably',
    body: 'Every render and action is in a hash chain with the exact payload that was sent. Press Verify chain, then Simulate tampering (it edits a stored entry, nothing is deleted): Verify shows the entry that no longer matches.',
    setup: (c) => { c.setPage('harness'); show('audit-panel'); },
  },
];

function GuidedTour({ step, onStep }: { step: number | undefined; onStep: (i: number | undefined) => void }) {
  if (step === undefined) {
    return (
      <div className="mb-4 flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
        <span>New here? A five-step tour shows what Cordon enforces, in about five minutes.</span>
        <Button size="sm" onClick={() => onStep(0)} data-testid="tour-start">Start the tour <ArrowRight /></Button>
      </div>
    );
  }
  const s = TOUR[step];
  if (s === undefined) return null;
  return (
    <div className="mb-4 grid gap-2 rounded-md border p-3" data-testid="tour">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2"><Badge variant="mono" data-testid="tour-step">{step + 1} / {TOUR.length}</Badge><span className="font-medium">{s.title}</span></span>
        <span className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => onStep(undefined)}>End tour</Button>
          <Button size="sm" variant="outline" disabled={step === 0} onClick={() => onStep(step - 1)}><ArrowLeft /> Back</Button>
          {step < TOUR.length - 1
            ? <Button size="sm" onClick={() => onStep(step + 1)} data-testid="tour-next">Next <ArrowRight /></Button>
            : <Button size="sm" onClick={() => onStep(undefined)} data-testid="tour-done">Done</Button>}
        </span>
      </div>
      <p className="text-muted-foreground text-sm">{s.body}</p>
    </div>
  );
}

/**
 * The admin console as the company's admins see it, signed in here with demo tokens. In a company
 * deployment the same screens sit behind the company's IdP (VITE_CORDON_OIDC_ISSUER).
 */
const DEMO_ADMINS = [
  { id: 'fiona@orbitly', label: 'Fiona, finance manager at Orbitly (her tenant only)' },
  { id: 'ada@cordon-ops', label: 'Ada, platform admin (every tenant, manifest changes)' },
  { id: 'lin@cordon-ops', label: 'Lin, security admin (every tenant, manifest changes)' },
  { id: 'sam@orbitly', label: 'Sam, support at Orbitly (no admin access)' },
] as const;

function DemoAdmin() {
  const [who, setWho] = useState<string>(DEMO_ADMINS[0].id);
  const token = useCallback(() => api.token(who), [who]);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Signed in through the company's IdP as</span>
        <select className="bg-background rounded-md border px-2 py-1 text-sm" aria-label="Admin" value={who} onChange={(e) => setWho(e.target.value)} data-testid="demo-admin">
          {DEMO_ADMINS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
      </div>
      <AdminConsole key={who} token={token} />
    </div>
  );
}

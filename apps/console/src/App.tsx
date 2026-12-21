// The Cordon console, laid out as the product a security or platform team would use: a sidebar of pages
// (overview, preview as a person, approvals, attack tests, the activity log, rules, the admin console and
// integrations) that you move between freely. A guided demo can walk a newcomer through them in order.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Bot, Building2, Check, EyeOff, Eye, FileCog, Inbox, LayoutDashboard, LoaderCircle, Lock, Play, Plug, RefreshCw,
  RotateCcw, ScrollText, ShieldAlert, ShieldCheck, Swords, UserCog, X,
} from 'lucide-react';
import { modelView, type ActionOutcome, type UiPayload } from '@facet/contract';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, DialogContent, DialogHeader, DialogTitle,
  CordonWordmark, OutcomeLine, Switch, Tabs, TabsList, TabsTrigger, WidgetView, cn,
} from '@facet/ui';
import { AdminConsole } from './AdminConsole';
import { ChangeRequests } from './ChangeRequests';
import { outcomeLabel, outcomeVariant } from './outcomes';
import { ManifestEditor } from './ManifestEditor';
import { DESK, MCP_HOST, api, subscribeAudit, subscribeChanges, type Approval, type AuditEntry, type DemoState, type Verify } from './api';

const CUSTOMER = 'ACME-114';
const roleLabel: Record<string, string> = { viewer: 'Viewer', support: 'Support', finance_manager: 'Finance manager' };
const firstName = (name: string) => name.split(' ')[0] ?? name;

type PageId = 'overview' | 'preview' | 'approvals' | 'attacks' | 'activity' | 'rules' | 'admin' | 'integrations';
const PAGES: { id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'preview', label: 'Preview as a person', icon: Eye },
  { id: 'approvals', label: 'Approvals', icon: Inbox },
  { id: 'attacks', label: 'Attack tests', icon: Swords },
  { id: 'activity', label: 'Activity log', icon: ScrollText },
  { id: 'rules', label: 'Rules', icon: FileCog },
  { id: 'admin', label: 'Admin console', icon: UserCog },
  { id: 'integrations', label: 'Integrations', icon: Plug },
];

/** The guided demo: each step opens a page as one person and says what to notice there. */
const DEMO: { page: PageId; as?: string; title: string; body: string }[] = [
  { page: 'preview', as: 'vera', title: 'One request, a different screen per person', body: 'Vera is a viewer. Contact details are masked and card data never leaves the server. The panel on the right says why.' },
  { page: 'preview', as: 'sam', title: 'Every click is checked again', body: 'Sam is in support. Refund $20 on ORB-1002 and it runs. Refund $740 on ORB-1001 and it waits, because refunds over $500 need a finance manager.' },
  { page: 'approvals', as: 'fiona', title: 'A finance manager approves', body: 'Fiona approves Sam\'s $740. Cordon checks the invoice and the flags again before the refund runs.' },
  { page: 'attacks', as: 'sam', title: 'An AI agent tries to break the rules', body: 'Each button sends what a prompt-injected agent could send. The server refuses it and names the rule.' },
  { page: 'activity', title: 'Proof of what each person saw', body: 'Every screen and click is chained by hash. Open an entry to see the exact payload, then simulate tampering and verify again.' },
  { page: 'rules', title: 'Admins change the rules together', body: 'Change who sees which field. Nothing changes until a second admin approves it.' },
];

export function App() {
  const [state, setState] = useState<DemoState>();
  const [tenant, setTenant] = useState('orbitly');
  const [userId, setUserId] = useState('vera@orbitly');
  const [token, setToken] = useState<string>();
  const [widget, setWidget] = useState<'invoices' | 'credits'>('invoices');
  const [payload, setPayload] = useState<UiPayload>();
  const [timing, setTiming] = useState<{ totalMs: number; backendMs: number }>();
  const [lastAct, setLastAct] = useState<{ capability: string; input: Record<string, unknown> }>();
  const [lastOutcome, setLastOutcome] = useState<ActionOutcome>();
  const [approvalOutcome, setApprovalOutcome] = useState<ActionOutcome>();
  const [history, setHistory] = useState<{ n: number; name: string; outcome: ActionOutcome; status: number }[]>([]);
  const [pendingFlag, setPendingFlag] = useState<string>();
  const [live, setLive] = useState(false);
  const [liveNote, setLiveNote] = useState<string>();
  const [page, setPage] = useState<PageId>('overview');
  const [surface, setSurface] = useState('ui');
  const [demoStep, setDemoStep] = useState<number>();
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [audit, setAudit] = useState<{ entries: AuditEntry[]; verify: Verify }>();
  const [snapshot, setSnapshot] = useState<{ entry: AuditEntry; body: unknown }>();
  const [manifest, setManifest] = useState('');
  const [proposals, setProposals] = useState(0);
  const [openapi, setOpenapi] = useState<string>();
  const record = (a: { name: string; outcome: ActionOutcome; status: number }) => setHistory((h) => [{ ...a, n: (h[0]?.n ?? 0) + 1 }, ...h].slice(0, 8));

  useEffect(() => {
    void api.state().then(setState);
    void api.manifest().then(setManifest);
    void api.openapi().then(setOpenapi);
  }, []);
  const users = useMemo(() => state?.users.filter((u) => u.tenantId === tenant) ?? [], [state, tenant]);
  const user = users.find((u) => u.id === userId);
  const flags = state?.tenants.find((t) => t.id === tenant)?.flags ?? {};
  const tenantName = state?.tenants.find((t) => t.id === tenant)?.name ?? tenant;

  useEffect(() => {
    const next = users[0];
    if (next !== undefined && !users.some((u) => u.id === userId)) setUserId(next.id);
  }, [users, userId]);
  useEffect(() => {
    setToken(undefined);
    setPayload(undefined);
    setLastOutcome(undefined);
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
      setLiveNote(`Updated on screen: ${reason} changed`);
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
    setLastOutcome(r);
    refreshApprovals();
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
  const attacks: Attack[] = token === undefined ? [] : [
    { name: 'Replay the last action', tries: 'Sends the same signed action a second time.', needs: 'last', go: () => run('Replay the last action', () => api.raw(token, '/v1/actions', lastAct)) },
    { name: 'Raise the amount', tries: 'Uses a valid refund action but asks for $99,999.', needs: 'capability', go: () => run('Raise the amount', () => api.raw(token, '/v1/actions', { capability: firstAction?.capability, input: { amount: 99_999 } })) },
    { name: 'Swap the invoice', tries: 'Slips another invoice into the input.', needs: 'capability', go: () => run('Swap the invoice', () => api.raw(token, '/v1/actions', { capability: firstAction?.capability, input: { amount: 10, id: 'inv_o_1003' } })) },
    {
      name: 'Use it in another company', tries: 'Hands the action to a user at another tenant.', needs: 'capability',
      go: async () => {
        const t = otherTenantUser === undefined ? undefined : await api.token(otherTenantUser.id);
        if (t !== undefined) await run('Use it in another company', () => api.raw(t, '/v1/actions', { capability: firstAction?.capability, input: { amount: 10 } }));
      },
    },
    { name: 'Forge an action', tries: 'Invents its own action token.', needs: 'none', go: () => run('Forge an action', () => api.raw(token, '/v1/actions', { capability: 'eyJhbGciOiJub25lIn0.eyJhY3QiOiJyZWZ1bmQifQ.', input: { amount: 900 } })) },
    { name: 'Call the backend directly', tries: 'Asks for the createRefund operation by name.', needs: 'none', go: () => run('Call the backend directly', () => api.raw(token, '/v1/actions', { op: 'createRefund', id: 'inv_o_1001', amount: 900 })) },
  ];

  const reset = () => void api.reset().then((s) => {
    setState(s);
    setHistory([]);
    setLastAct(undefined);
    setLastOutcome(undefined);
    setApprovalOutcome(undefined);
    void render();
    void api.manifest().then(setManifest);
  });

  if (state === undefined) return <p className="text-muted-foreground p-8">Connecting to the Cordon proxy…</p>;
  // The people who run Cordon (not a tenant's users): they propose and approve manifest changes.
  const operators = state.users.filter((u) => !state.tenants.some((t) => t.id === u.tenantId));
  const pending = approvals.filter((a) => a.status === 'pending').length;
  const asPerson = (prefix: string | undefined) => {
    if (prefix === undefined) return;
    const who = users.find((u) => u.id.startsWith(`${prefix}@`));
    if (who !== undefined) setUserId(who.id);
  };
  const go = (id: PageId) => {
    setPage(id);
    window.scrollTo({ top: 0 });
  };
  const showStep = (i: number) => {
    const s = DEMO[i];
    if (s === undefined) return;
    setDemoStep(i);
    asPerson(s.as);
    if (s.page === 'preview') setSurface('ui');
    go(s.page);
  };
  const persona = (
    <PersonaStrip users={users} userId={userId} onUser={setUserId} liveNote={liveNote} />
  );

  return (
    <div className="min-h-screen md:grid md:grid-cols-[236px_minmax(0,1fr)]">
      {/* ---------- sidebar ---------- */}
      <aside className="bg-card/40 flex flex-col gap-4 border-b p-3 md:sticky md:top-0 md:h-screen md:border-r md:border-b-0 md:p-4">
        <div className="flex items-center justify-between gap-2 px-1">
          <CordonWordmark />
        </div>
        <label className="grid gap-1 px-1 text-xs">
          <span className="text-muted-foreground">Company</span>
          <span className="relative flex items-center">
            <Building2 className="text-muted-foreground pointer-events-none absolute left-2 size-4" aria-hidden />
            <select className="bg-background w-full rounded-md border py-1.5 pr-2 pl-8 text-sm" value={tenant} onChange={(e) => setTenant(e.target.value)} data-testid="tenant">
              {state.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </span>
        </label>
        <nav aria-label="Console" className="flex gap-1 overflow-x-auto md:grid md:overflow-visible" data-testid="nav">
          {PAGES.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => go(id)} aria-current={id === page ? 'page' : undefined} data-testid={`nav-${id}`}
              className={cn('flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
                id === page ? 'bg-accent text-foreground font-medium' : 'text-muted-foreground hover:text-foreground hover:bg-accent/60')}>
              <Icon className="size-4 shrink-0" />
              <span className="whitespace-nowrap">{label}</span>
              {id === 'approvals' && pending > 0 && <Badge variant="approval" className="ml-auto">{pending}</Badge>}
              {id === 'activity' && audit?.verify.ok === false && <Badge variant="deny" className="ml-auto">broken</Badge>}
            </button>
          ))}
        </nav>
        <div className="mt-auto hidden gap-1 border-t pt-3 md:grid">
          <Button variant="outline" size="sm" className="justify-start" onClick={() => showStep(0)} data-testid="demo-start"><Play /> Guided demo</Button>
          <Button variant="ghost" size="sm" className="text-muted-foreground justify-start" onClick={reset} data-testid="reset"><RotateCcw /> Reset demo data</Button>
        </div>
      </aside>

      {/* ---------- pages ---------- */}
      <main className="mx-auto grid w-full max-w-[1280px] content-start gap-5 px-5 py-6 md:px-8">
        {page === 'overview' && (
          <Overview tenantName={tenantName} audit={audit} pending={pending} onGo={go} onDemo={() => showStep(0)} />
        )}

        {/* Kept mounted while other pages are open, so an embedded screen keeps running and can show a change arrive. */}
        <div hidden={page !== 'preview'}>
          <div className="grid gap-5">
            <PageHeader title="Preview as a person" description="Send the same request as anyone at the company and see what Cordon returns to each place it runs." />
            {page === 'preview' && persona}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
              <div className="grid min-w-0 content-start gap-3 overflow-x-auto">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <WidgetPicker widget={widget} onWidget={setWidget} />
                  <Tabs value={surface} onValueChange={setSurface}>
                    <TabsList aria-label="Where it is shown" className="max-w-full justify-start overflow-x-auto">
                      <TabsTrigger value="ui">Cordon preview</TabsTrigger>
                      <TabsTrigger value="mcp">In Claude (MCP)</TabsTrigger>
                      <TabsTrigger value="desk">In the company's own app</TabsTrigger>
                      <TabsTrigger value="model">What the AI model receives</TabsTrigger>
                    </TabsList>
                  </Tabs>
                </div>
                {surface === 'ui' && payload !== undefined && <WidgetView payload={payload} onAct={act} onChanged={() => void render()} />}
                {surface === 'model' && (
                  <Card>
                    <CardHeader><CardTitle className="flex items-center gap-2"><Bot className="size-4" /> What the AI model receives</CardTitle><CardDescription>Only fields marked for the model. No contact details, no action tokens.</CardDescription></CardHeader>
                    <CardContent><pre className="bg-muted max-h-[460px] overflow-auto rounded-md p-3 text-xs" data-testid="model-view">{payload === undefined ? '' : JSON.stringify(modelView(payload), null, 2)}</pre></CardContent>
                  </Card>
                )}
                {surface === 'mcp' && <iframe title="Reference MCP Apps host" key={`${userId}-${widget}`} src={`${MCP_HOST}/?as=${encodeURIComponent(userId)}&tool=${widget}`} className="h-[600px] w-full rounded-md border" />}
                {surface === 'desk' && <iframe title="The company's own support desk" key={`desk-${userId}`} src={`${DESK}/?as=${encodeURIComponent(userId)}`} className="h-[600px] w-full rounded-md border bg-white" />}
              </div>
              <aside className="grid min-w-0 content-start gap-4">
                <WhyPanel payload={payload} personName={user?.name} timing={timing} />
                <Card>
                  <CardHeader><CardTitle>Last action</CardTitle><CardDescription>Checked on the server against the fresh record, the rules and the flags.</CardDescription></CardHeader>
                  <CardContent data-testid="act-outcome"><Decision outcome={lastOutcome} empty="Nothing yet. Use a Refund button on the left." /></CardContent>
                </Card>
                <RoleChange user={user} roles={state.roles} onRole={(r) => user !== undefined && void api.setRoles(user.id, [r]).then(setState)} />
              </aside>
            </div>
          </div>
        </div>

        {page === 'approvals' && (
          <>
            <PageHeader title="Approvals" description="Actions over a limit wait here. Only a finance manager can approve, and never a request they made themselves." />
            {persona}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
              <ApprovalsCard approvals={approvals} onApprove={(id) => token !== undefined && void api.decide(token, id, 'approve').then((o) => { setApprovalOutcome(o); refreshApprovals(); void render(); })} />
              <Card className="content-start">
                <CardHeader><CardTitle>Last decision</CardTitle></CardHeader>
                <CardContent data-testid="approval-outcome"><Decision outcome={approvalOutcome} empty="Nothing approved yet." /></CardContent>
              </Card>
            </div>
          </>
        )}

        {page === 'attacks' && (
          <>
            <PageHeader title="Attack tests" description="What a prompt-injected AI agent would try. Each attempt goes to the server and is refused with the rule that stopped it." />
            {persona}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <Card id="attacks" className="min-w-0">
                <CardContent className="grid gap-2 pt-2">
                  {firstAction === undefined && <p className="text-approval text-sm">Some tests need an action on screen. Pick Sam or Fiona above.</p>}
                  <ul className="grid divide-y">
                    {attacks.map((a) => {
                      const last = history.find((h) => h.name === a.name);
                      const disabled = (a.needs === 'capability' && firstAction === undefined) || (a.needs === 'last' && lastAct === undefined);
                      return (
                        <li key={a.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium">{a.name}</div>
                            <div className="text-muted-foreground text-xs">{a.tries}{a.needs === 'last' && lastAct === undefined ? ' Run an action in Preview first.' : ''}</div>
                          </div>
                          <div className="flex items-center gap-2">
                            {last !== undefined && <Badge variant={outcomeVariant(last.outcome.outcome)}>{outcomeLabel[last.outcome.outcome] ?? last.outcome.outcome}</Badge>}
                            <Button size="sm" variant="outline" disabled={disabled} onClick={() => void a.go()}>Try it</Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
              <Card className="content-start">
                <CardHeader><CardTitle>What the server decided</CardTitle><CardDescription>Newest first, with the rule that decided.</CardDescription></CardHeader>
                <CardContent className="grid gap-3">
                  {history.length === 0 && <p className="text-muted-foreground text-sm">Run a test on the left.</p>}
                  {history[0] !== undefined && <div data-testid="attack-outcome"><span className="text-sm font-medium">{history[0].name}</span> <Badge variant="outline">HTTP {history[0].status}</Badge><OutcomeLine outcome={history[0].outcome} /></div>}
                  {history.length > 1 && (
                    <ol className="grid gap-1 border-t pt-2 text-xs" data-testid="attack-history">
                      {history.slice(1).map((h) => (
                        <li key={h.n} className="flex items-center justify-between gap-2">
                          <span className="truncate">{h.name}: <code>{h.outcome.rule}</code></span>
                          <Badge variant={outcomeVariant(h.outcome.outcome)}>{outcomeLabel[h.outcome.outcome] ?? h.outcome.outcome}</Badge>
                        </li>
                      ))}
                    </ol>
                  )}
                </CardContent>
              </Card>
            </div>
          </>
        )}

        {page === 'activity' && (
          <>
            <PageHeader title="Activity log" description={`Every screen and click at ${tenantName}, in a hash chain. Each screen's exact payload is kept, so you can show what a person saw.`} />
            <AuditPanel tenant={tenantName} audit={audit} onOpen={(e) => e.snapshot !== undefined && void api.snapshot(e.snapshot).then((body) => setSnapshot({ entry: e, body }))}
              onTamper={(seq) => void api.tamper(tenant, seq).then(() => refreshAudit())} onVerify={refreshAudit} />
          </>
        )}

        {page === 'rules' && (
          <>
            <PageHeader title="Rules" description="Who sees which field, and which actions need approval. A change needs a second admin, and every version can be restored." />
            <div className="grid min-w-0 gap-4 overflow-x-auto">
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
          </>
        )}

        {page === 'admin' && (
          <>
            <PageHeader title="Admin console" description="What an admin sees after signing in with the company account. Here you pick who is signed in." />
            <DemoAdmin />
          </>
        )}

        {page === 'integrations' && (
          <Integrations state={state} tenantName={tenantName} users={users} flags={flags} pendingFlag={pendingFlag} onFlag={(k, v) => void toggleFlag(k, v)}
            onRole={(id, r) => void api.setRoles(id, [r]).then(setState)} live={live} onLive={setLive} timing={timing} onRender={() => void render()} />
        )}
      </main>

      {demoStep !== undefined && (
        <GuidedDemo step={demoStep} onStep={showStep} onExit={() => setDemoStep(undefined)} />
      )}

      {snapshot !== undefined && (
        <Dialog open onOpenChange={(o) => !o && setSnapshot(undefined)}>
          <DialogContent className="max-w-3xl">
            <DialogHeader><DialogTitle>Entry #{snapshot.entry.seq}: {snapshot.entry.kind === 'manifest.update' ? 'the rules that took effect' : 'exactly what was shown'}</DialogTitle></DialogHeader>
            <pre className="bg-muted max-h-[60vh] overflow-auto rounded-md p-3 text-xs">{isManifestSnapshot(snapshot.body) ? snapshot.body.manifest : JSON.stringify(snapshot.body, null, 2)}</pre>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

interface Attack { name: string; tries: string; needs: 'capability' | 'last' | 'none'; go: () => Promise<void> }

function PageHeader({ title, description }: { title: string; description: string }) {
  return (
    <header className="grid gap-1" data-testid="page-header">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-muted-foreground max-w-[80ch] text-sm">{description}</p>
    </header>
  );
}

function Decision({ outcome, empty }: { outcome: ActionOutcome | undefined; empty: string }) {
  if (outcome === undefined) return <p className="text-muted-foreground text-sm">{empty}</p>;
  return (
    <div className="grid gap-1 text-sm">
      <Badge className="w-fit" variant={outcomeVariant(outcome.outcome)}>{outcomeLabel[outcome.outcome] ?? outcome.outcome}</Badge>
      <span className="text-muted-foreground">{outcome.reason}</span>
      <code className="text-muted-foreground text-xs">{outcome.rule}</code>
    </div>
  );
}

/** The first page: what Cordon decided for this company, and where to go next. */
function Overview({ tenantName, audit, pending, onGo, onDemo }: {
  tenantName: string; audit: { entries: AuditEntry[]; verify: Verify } | undefined; pending: number; onGo: (p: PageId) => void; onDemo: () => void;
}) {
  const entries = audit?.entries ?? [];
  const count = (f: (e: AuditEntry) => boolean) => entries.filter(f).length;
  const stats = [
    { label: 'Screens shown', value: count((e) => e.kind === 'render' && e.outcome === 'rendered') },
    { label: 'Actions run', value: count((e) => e.kind === 'action' && e.outcome === 'executed') },
    { label: 'Actions blocked', value: count((e) => e.outcome === 'blocked' || e.outcome === 'refused') },
    { label: 'Waiting for approval', value: pending },
  ];
  const recent = [...entries].reverse().slice(0, 8);
  return (
    <div className="grid gap-6" data-testid="overview">
      <PageHeader title={`Overview of ${tenantName}`} description="Cordon sits between the company's AI agents and its systems. It decides what each person's screen shows and checks every click again on the server." />
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Totals">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border p-4">
            <div className="text-3xl font-semibold tabular-nums">{s.value}</div>
            <div className="text-muted-foreground text-sm">{s.label}</div>
          </div>
        ))}
      </section>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="min-w-0">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle>Recent decisions</CardTitle>
            {audit !== undefined && (audit.verify.ok
              ? <Badge variant="allow"><ShieldCheck /> log verified</Badge>
              : <Badge variant="deny"><ShieldAlert /> log broken at #{audit.verify.brokenAt}</Badge>)}
          </CardHeader>
          <CardContent>
            {recent.length === 0
              ? <p className="text-muted-foreground text-sm">Nothing yet. Open Preview as a person to send the first request.</p>
              : (
                <ul className="grid divide-y text-sm">
                  {recent.map((e) => (
                    <li key={e.seq} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0 truncate"><span className="font-medium">{e.actor.userId}</span> <span className="text-muted-foreground">{e.kind === 'render' ? `opened ${e.widget}` : e.kind === 'action' ? (e.action ?? 'action') : e.kind}</span></span>
                      <Badge variant={outcomeVariant(e.outcome)}>{outcomeLabel[e.outcome] ?? e.outcome}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            <Button variant="link" className="mt-2 h-auto p-0" onClick={() => onGo('activity')}>Open the activity log <ArrowRight /></Button>
          </CardContent>
        </Card>
        <Card className="content-start">
          <CardHeader><CardTitle>Start here</CardTitle><CardDescription>New to Cordon? The guided demo takes about six steps.</CardDescription></CardHeader>
          <CardContent className="grid gap-2">
            <Button onClick={onDemo} data-testid="overview-demo"><Play /> Start the guided demo</Button>
            <Button variant="outline" onClick={() => onGo('preview')}><Eye /> Preview as a person</Button>
            <Button variant="outline" onClick={() => onGo('attacks')}><Swords /> Run the attack tests</Button>
            <p className="text-muted-foreground pt-2 text-xs">Cordon serves the same rules to Claude and other MCP hosts, to the company's own app through its SDK, and to any agent through its API.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** A small card that walks a newcomer through the pages in order, without taking the page over. */
function GuidedDemo({ step, onStep, onExit }: { step: number; onStep: (i: number) => void; onExit: () => void }) {
  const s = DEMO[step];
  if (s === undefined) return null;
  const last = step === DEMO.length - 1;
  return (
    <section role="dialog" aria-label="Guided demo" data-testid="demo"
      className="bg-popover text-popover-foreground fixed right-4 bottom-4 z-40 grid w-[min(380px,calc(100vw-2rem))] gap-3 rounded-lg border p-4 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs tabular-nums" data-testid="demo-step">Guided demo, step {step + 1} of {DEMO.length}</span>
        <Button size="icon" variant="ghost" className="size-7" onClick={onExit} aria-label="Close the guided demo" data-testid="demo-exit"><X /></Button>
      </div>
      <div className="grid gap-1">
        <h2 className="font-medium" data-testid="demo-title">{s.title}</h2>
        <p className="text-muted-foreground text-sm">{s.body}</p>
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={step === 0} onClick={() => onStep(step - 1)}><ArrowLeft /> Back</Button>
        {last
          ? <Button size="sm" onClick={onExit} data-testid="demo-done"><Check /> Done</Button>
          : <Button size="sm" onClick={() => onStep(step + 1)} data-testid="demo-next">Next <ArrowRight /></Button>}
      </div>
    </section>
  );
}

function PersonaStrip({ users, userId, onUser, liveNote }: {
  users: DemoState['users']; userId: string; onUser: (u: string) => void; liveNote?: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-2" data-testid="persona-strip">
      <span className="text-muted-foreground pl-1 text-sm">Acting as</span>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Person">
        {users.map((u) => (
          <button key={u.id} type="button" role="radio" aria-checked={u.id === userId} onClick={() => onUser(u.id)} data-testid={`user-${u.id}`}
            className={cn('flex items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm transition-colors focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
              u.id === userId ? 'border-foreground bg-foreground text-background' : 'hover:bg-accent border-transparent')}>
            <span className="font-medium">{firstName(u.name)}</span>
            <span className={cn('text-xs', u.id === userId ? 'text-background/70' : 'text-muted-foreground')}>{u.roles.map((r) => roleLabel[r] ?? r).join(', ')}</span>
          </button>
        ))}
      </div>
      {liveNote !== undefined && <Badge variant="approval" className="ml-auto" data-testid="live-note">{liveNote}</Badge>}
    </div>
  );
}

function WidgetPicker({ widget, onWidget }: { widget: 'invoices' | 'credits'; onWidget: (w: 'invoices' | 'credits') => void }) {
  return (
    <div className="flex gap-1" role="group" aria-label="Screen">
      {(['invoices', 'credits'] as const).map((w) => (
        <Button key={w} size="sm" aria-pressed={w === widget} variant={w === widget ? 'secondary' : 'ghost'} onClick={() => onWidget(w)}>{w === 'invoices' ? 'Invoices' : 'Account credits'}</Button>
      ))}
    </div>
  );
}

/** Why the screen looks the way it does, in plain words, from the payload Cordon sent. */
function WhyPanel({ payload, personName, timing }: { payload: UiPayload | undefined; personName: string | undefined; timing: { totalMs: number; backendMs: number } | undefined }) {
  if (payload === undefined) return null;
  const who = personName === undefined ? 'this person' : firstName(personName);
  if (payload.kind === 'unavailable') {
    return (
      <Card data-testid="why">
        <CardHeader><CardTitle>Why {who} sees nothing</CardTitle></CardHeader>
        <CardContent className="text-sm">{payload.reason}</CardContent>
      </Card>
    );
  }
  const clear = payload.fields.filter((f) => f.treatment === 'clear');
  const masked = payload.fields.filter((f) => f.treatment === 'masked');
  const toModel = payload.fields.filter((f) => f.toModel && f.treatment === 'clear');
  const hidden = payload.notices.flatMap((n) => n.startsWith('Hidden for your role: ') ? n.slice('Hidden for your role: '.length).replace(/\.$/, '').split(', ') : []);
  const actions = [...new Set(payload.rows.flatMap((r) => r.actions.map((a) => a.label)))];
  return (
    <Card data-testid="why">
      <CardHeader>
        <CardTitle>Why {who} sees this</CardTitle>
        <CardDescription>Decided by Cordon for this request, before anything reached the screen.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <WhyRow icon={<ShieldCheck className="text-allow size-4" />} title="Shown" items={clear.map((f) => f.label)} />
        {masked.length > 0 && <WhyRow icon={<Lock className="text-approval size-4" />} title="Masked for this role" items={masked.map((f) => f.label)} />}
        {hidden.length > 0 && <WhyRow icon={<EyeOff className="text-deny size-4" />} title="Never sent to the screen" items={hidden} />}
        <WhyRow icon={<ArrowRight className="size-4" />} title="Actions allowed" items={actions.length === 0 ? ['None for this role'] : actions} />
        <WhyRow icon={<Bot className="size-4" />} title="The AI model receives" items={toModel.length === 0 ? ['No field values'] : toModel.map((f) => f.label)} />
        {timing !== undefined && (
          <p className="text-muted-foreground border-t pt-3 text-xs" data-testid="overhead">Cordon added {(timing.totalMs - timing.backendMs).toFixed(1)} ms; the backend took {timing.backendMs.toFixed(1)} ms.</p>
        )}
      </CardContent>
    </Card>
  );
}

function WhyRow({ icon, title, items }: { icon: React.ReactNode; title: string; items: readonly string[] }) {
  return (
    <div className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-2">
      <span className="pt-0.5" aria-hidden>{icon}</span>
      <div>
        <div className="font-medium">{title}</div>
        <p className="text-muted-foreground">{items.join(', ')}</p>
      </div>
    </div>
  );
}

function ApprovalsCard({ approvals, onApprove }: { approvals: Approval[]; onApprove: (id: string) => void }) {
  return (
    <Card>
      <CardHeader><CardTitle>Waiting for a finance manager</CardTitle><CardDescription>Only a finance manager can approve, and never their own request.</CardDescription></CardHeader>
      <CardContent className="grid gap-2">
        {approvals.length === 0 && <p className="text-muted-foreground text-sm">Nothing waiting.</p>}
        {approvals.map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
            <div className="min-w-0">
              <div className="font-medium">{a.label} ${String(a.input.amount)} on {a.recordId}</div>
              <div className="text-muted-foreground text-xs">Asked by {a.requestedBy.userId}. {a.reason}</div>
            </div>
            {a.status === 'pending'
              ? a.canDecide
                ? <Button size="sm" className="shrink-0" onClick={() => onApprove(a.id)} data-testid="approve">Approve</Button>
                : <Badge variant="approval">waiting</Badge>
              : <Badge variant={a.status === 'executed' ? 'allow' : a.status === 'rejected' ? 'deny' : 'mono'}>{a.status}</Badge>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function RoleChange({ user, roles, onRole }: { user: DemoState['users'][number] | undefined; roles: string[]; onRole: (r: string) => void }) {
  if (user === undefined) return null;
  return (
    <div className="grid gap-2 rounded-lg border border-dashed p-4">
      <div className="flex items-center gap-2 text-sm font-medium"><ShieldAlert className="size-4" /> Revoke access mid-session</div>
      <p className="text-muted-foreground text-xs">Change {firstName(user.name)}'s role in the company's policy engine, then press a Refund button that is still on screen. Cordon refuses the click.</p>
      <div className="flex flex-wrap gap-1">
        {roles.map((r) => <Button key={r} size="sm" variant={user.roles.includes(r) ? 'secondary' : 'ghost'} onClick={() => onRole(r)} data-testid={`role-${r}`}>{roleLabel[r] ?? r}</Button>)}
      </div>
    </div>
  );
}

/** What the company already runs, which Cordon reads live: its people and roles, and its feature flags. */
function Integrations({ state, tenantName, users, flags, pendingFlag, onFlag, onRole, live, onLive, timing, onRender }: {
  state: DemoState; tenantName: string; users: DemoState['users']; flags: Record<string, boolean>; pendingFlag: string | undefined;
  onFlag: (k: string, v: boolean) => void; onRole: (id: string, r: string) => void;
  live: boolean; onLive: (v: boolean) => void; timing: { totalMs: number; backendMs: number } | undefined; onRender: () => void;
}) {
  return (
    <>
      <PageHeader title="Integrations" description={`Cordon does not keep its own users or flags. It reads them live from what ${tenantName} already runs, so a change there takes effect on the next request.`} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>People and roles</CardTitle><CardDescription>From the company's sign-in provider and policy engine. Here you can change a role to see the effect.</CardDescription></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {users.map((u) => (
              <div key={u.id} className="flex items-center justify-between gap-2">
                <span>{u.name} <span className="text-muted-foreground">{u.id}</span></span>
                <select className="bg-background rounded-md border px-2 py-1" value={u.roles[0] ?? ''} onChange={(e) => onRole(u.id, e.target.value)} aria-label={`${u.name}'s role`} data-testid={`setup-role-${u.id}`}>
                  {state.roles.map((r) => <option key={r} value={r}>{roleLabel[r] ?? r}</option>)}
                </select>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Feature flags</CardTitle><CardDescription>From the company's flag service. Turning one off removes the matching action from every screen.</CardDescription></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {Object.entries(flags).map(([k, v]) => (
              <label key={k} className="flex items-center justify-between gap-2">
                <code>{k}</code>
                <span className="flex items-center gap-2">
                  {pendingFlag === k && <Badge variant="mono" data-testid={`flag-pending-${k}`}><LoaderCircle className="animate-spin" /> reaching the flag service</Badge>}
                  <Switch checked={v} disabled={pendingFlag !== undefined} onCheckedChange={(on) => onFlag(k, on)} data-testid={`flag-${k}`} />
                </span>
              </label>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Live updates</CardTitle><CardDescription>When on, Cordon pushes a change in roles, flags or rules to screens that are already open, so a button that is no longer allowed disappears by itself.</CardDescription></CardHeader>
          <CardContent>
            <label className="flex items-center justify-between gap-2 text-sm">
              <span>Update open screens when something changes</span>
              <Switch checked={live} onCheckedChange={onLive} data-testid="live-switch" />
            </label>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Speed</CardTitle><CardDescription>How much time Cordon adds to a request, next to the backend's own time.</CardDescription></CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">{timing === undefined ? 'No request yet.' : `Last request: Cordon ${(timing.totalMs - timing.backendMs).toFixed(1)} ms, backend ${timing.backendMs.toFixed(1)} ms`}</span>
            <Button size="sm" variant="outline" onClick={onRender} data-testid="render"><RefreshCw /> Send the request again</Button>
          </CardContent>
        </Card>
      </div>
    </>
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
      <AdminConsole key={who} token={token} embedded />
    </div>
  );
}

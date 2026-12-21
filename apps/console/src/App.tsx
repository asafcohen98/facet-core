// The live demo, told as five chapters a newcomer can follow in order: what a person sees (and why), acting
// on it, an AI agent trying to break the rules, proof of what was shown, and how admins govern it. Who is
// asking stays in one strip at the top; the company's own setup (roles and flags) sits behind one button.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Bot, Building2, Check, EyeOff, LoaderCircle, Lock, RefreshCw, RotateCcw, Settings2, ShieldAlert, ShieldCheck, Swords } from 'lucide-react';
import { modelView, type ActionOutcome, type UiPayload } from '@facet/contract';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  CordonWordmark, OutcomeLine, Switch, Tabs, TabsContent, TabsList, TabsTrigger, WidgetView, cn,
} from '@facet/ui';
import { AdminConsole } from './AdminConsole';
import { ChangeRequests } from './ChangeRequests';
import { outcomeLabel, outcomeVariant } from './outcomes';
import { ManifestEditor } from './ManifestEditor';
import { DESK, MCP_HOST, api, subscribeAudit, subscribeChanges, type Approval, type AuditEntry, type DemoState, type Verify } from './api';

const CUSTOMER = 'ACME-114';
const roleLabel: Record<string, string> = { viewer: 'Viewer', support: 'Support', finance_manager: 'Finance manager' };
const firstName = (name: string) => name.split(' ')[0] ?? name;

type ChapterId = 'see' | 'act' | 'attack' | 'prove' | 'govern';
const CHAPTERS: { id: ChapterId; title: string; lead: string; notice: string; persona?: string }[] = [
  {
    id: 'see', title: 'See', lead: 'One request, a different screen for each person',
    notice: 'Switch between Vera, Sam and Fiona. The data comes from the same backend; Cordon decides what each person and the AI model receive.',
    persona: 'vera',
  },
  {
    id: 'act', title: 'Act', lead: 'Actions are checked again when someone clicks',
    notice: 'As Sam, refund $20 on ORB-1002 (it runs) and $740 on ORB-1001 (over $500, so it waits for a finance manager). Then switch to Fiona and approve it.',
    persona: 'sam',
  },
  {
    id: 'attack', title: 'Try to break it', lead: 'What a prompt-injected AI agent would try',
    notice: 'Each attempt goes to the server and is refused with the rule that stopped it. Nothing here depends on the agent behaving.',
    persona: 'sam',
  },
  {
    id: 'prove', title: 'Prove it', lead: 'A tamper-evident record of what each person saw',
    notice: 'Every screen and click is chained by hash. Open an entry to see the exact payload, then simulate tampering and verify again.',
  },
  {
    id: 'govern', title: 'Govern', lead: 'Admins change the rules, with a second admin approving',
    notice: 'Rules live in one manifest. A change needs a second admin, and admins sign in with the company account.',
  },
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
  const [history, setHistory] = useState<{ n: number; name: string; outcome: ActionOutcome; status: number }[]>([]);
  const [pendingFlag, setPendingFlag] = useState<string>();
  const [live, setLive] = useState(false);
  const [liveNote, setLiveNote] = useState<string>();
  const [chapter, setChapter] = useState<ChapterId>('see');
  const [surface, setSurface] = useState('ui');
  const [setupOpen, setSetupOpen] = useState(false);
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
    void render();
    void api.manifest().then(setManifest);
  });

  if (state === undefined) return <p className="text-muted-foreground p-8">Connecting to the Cordon proxy…</p>;
  // The people who run Cordon (not a tenant's users): they propose and approve manifest changes.
  const operators = state.users.filter((u) => !state.tenants.some((t) => t.id === u.tenantId));
  const index = CHAPTERS.findIndex((c) => c.id === chapter);
  const current = CHAPTERS[Math.max(0, index)] as (typeof CHAPTERS)[number];
  const go = (id: ChapterId) => {
    if (id === chapter) return;
    setChapter(id);
    const c = CHAPTERS.find((x) => x.id === id);
    const who = c?.persona === undefined ? undefined : users.find((u) => u.id.startsWith(`${c.persona}@`)) ?? users.find((u) => u.roles.includes(c.persona === 'vera' ? 'viewer' : 'support'));
    if (who !== undefined) setUserId(who.id);
    if (id === 'see') setSurface('ui');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const personaStrip = chapter === 'see' || chapter === 'act' || chapter === 'attack';

  return (
    <div className="mx-auto grid max-w-[1480px] gap-5 px-5 py-4">
      {/* ---------- top bar: the story, and the two global controls ---------- */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <CordonWordmark />
          <span className="text-muted-foreground hidden text-sm md:inline">Live demo</span>
        </div>
        <nav aria-label="Demo chapters" className="flex flex-wrap items-center gap-1" data-testid="chapters">
          {CHAPTERS.map((c, i) => (
            <button key={c.id} type="button" onClick={() => go(c.id)} aria-current={c.id === chapter ? 'step' : undefined} data-testid={`chapter-${c.id}`}
              className={cn('flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
                c.id === chapter ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground hover:bg-accent')}>
              <span className={cn('flex size-5 items-center justify-center rounded-full border text-[11px] tabular-nums', c.id === chapter ? 'border-background/40' : 'border-foreground/25', i < index && 'border-allow/60 text-allow')}>
                {i < index ? <Check className="size-3" /> : i + 1}
              </span>
              {c.title}
            </button>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setSetupOpen(true)} data-testid="company-setup"><Settings2 /> Company setup</Button>
          <Button variant="ghost" size="sm" onClick={reset} data-testid="reset"><RotateCcw /> Reset</Button>
        </div>
      </header>

      {/* ---------- what this chapter shows ---------- */}
      <section className="grid gap-1" data-testid="chapter-intro">
        <h1 className="text-2xl font-semibold tracking-tight">{current.lead}</h1>
        <p className="text-muted-foreground max-w-[80ch] text-sm">{current.notice}</p>
      </section>

      {personaStrip && (
        <PersonaStrip tenant={tenant} tenants={state.tenants} onTenant={setTenant} users={users} userId={userId} onUser={setUserId} liveNote={liveNote} />
      )}

      {chapter === 'see' && (
        <TwoColumn
          main={(
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <WidgetPicker widget={widget} onWidget={setWidget} />
                <Tabs value={surface} onValueChange={setSurface}>
                  <TabsList aria-label="Where it is shown" className="max-w-full justify-start overflow-x-auto">
                    <TabsTrigger value="ui">Cordon preview</TabsTrigger>
                    <TabsTrigger value="mcp">In Claude (MCP)</TabsTrigger>
                    <TabsTrigger value="desk">In the company's app</TabsTrigger>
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
          )}
          rail={<WhyPanel payload={payload} personName={user?.name} timing={timing} />}
        />
      )}

      {chapter === 'act' && (
        <TwoColumn
          main={(
            <div className="grid gap-3">
              <WidgetPicker widget={widget} onWidget={setWidget} />
              {payload !== undefined && <WidgetView payload={payload} onAct={act} onChanged={() => void render()} />}
            </div>
          )}
          rail={(
            <div className="grid content-start gap-4">
              <Card>
                <CardHeader><CardTitle>Last action</CardTitle><CardDescription>Checked on the server against the fresh record, the rules and the flags.</CardDescription></CardHeader>
                <CardContent data-testid="act-outcome">{lastOutcome === undefined
                  ? <p className="text-muted-foreground text-sm">Nothing yet. Use a Refund button on the left.</p>
                  : <div className="grid gap-1 text-sm"><Badge className="w-fit" variant={outcomeVariant(lastOutcome.outcome)}>{outcomeLabel[lastOutcome.outcome] ?? lastOutcome.outcome}</Badge><span className="text-muted-foreground">{lastOutcome.reason}</span><code className="text-muted-foreground text-xs">{lastOutcome.rule}</code></div>}
                </CardContent>
              </Card>
              <ApprovalsCard approvals={approvals} onApprove={(id) => token !== undefined && void api.decide(token, id, 'approve').then((o) => { setLastOutcome(o); refreshApprovals(); void render(); })} />
              <RoleChange user={user} roles={state.roles} onRole={(r) => user !== undefined && void api.setRoles(user.id, [r]).then(setState)} />
            </div>
          )}
        />
      )}

      {chapter === 'attack' && (
        <TwoColumn
          main={(
            <Card id="attacks">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Swords className="size-4" /> Attacks to try as {user === undefined ? 'this person' : firstName(user.name)}</CardTitle>
                <CardDescription>The buttons send what an agent could send. The Action Gate decides.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-2">
                {firstAction === undefined && <p className="text-approval text-sm">Some attacks need an action on screen. Pick Sam or Fiona above.</p>}
                <ul className="grid divide-y">
                  {attacks.map((a) => {
                    const last = history.find((h) => h.name === a.name);
                    const disabled = (a.needs === 'capability' && firstAction === undefined) || (a.needs === 'last' && lastAct === undefined);
                    return (
                      <li key={a.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{a.name}</div>
                          <div className="text-muted-foreground text-xs">{a.tries}{a.needs === 'last' && lastAct === undefined ? ' Run an action in Act first.' : ''}</div>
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
          )}
          rail={(
            <Card>
              <CardHeader><CardTitle>What the server decided</CardTitle><CardDescription>Newest first, with the rule that decided.</CardDescription></CardHeader>
              <CardContent className="grid gap-3">
                {history.length === 0 && <p className="text-muted-foreground text-sm">Try an attack on the left.</p>}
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
          )}
        />
      )}

      {chapter === 'prove' && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <AuditPanel tenant={tenantName} audit={audit} onOpen={(e) => e.snapshot !== undefined && void api.snapshot(e.snapshot).then((body) => setSnapshot({ entry: e, body }))}
            onTamper={(seq) => void api.tamper(tenant, seq).then(() => refreshAudit())} onVerify={refreshAudit} />
          <Card className="content-start">
            <CardHeader><CardTitle>How the proof works</CardTitle></CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <p>Each entry stores the hash of the entry before it, so changing one breaks every link after it.</p>
              <p>Each screen's exact payload is kept by its hash. It can be deleted after a retention period, or encrypted, and the chain still checks.</p>
              <p className="text-muted-foreground">Showing: {tenantName}. Switch company in Company setup.</p>
            </CardContent>
          </Card>
        </div>
      )}

      {chapter === 'govern' && (
        <Tabs defaultValue="rules">
          <TabsList>
            <TabsTrigger value="rules">Change the rules</TabsTrigger>
            <TabsTrigger value="admin">Admin console</TabsTrigger>
          </TabsList>
          <TabsContent value="rules">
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
          </TabsContent>
          <TabsContent value="admin"><DemoAdmin /></TabsContent>
        </Tabs>
      )}

      {/* ---------- next / back ---------- */}
      <footer className="flex items-center justify-between border-t pt-4">
        <Button variant="ghost" disabled={index === 0} onClick={() => go(CHAPTERS[index - 1]?.id ?? 'see')}><ArrowLeft /> Back</Button>
        {index < CHAPTERS.length - 1
          ? <Button onClick={() => go(CHAPTERS[index + 1]?.id ?? 'govern')} data-testid="chapter-next">Next: {CHAPTERS[index + 1]?.title} <ArrowRight /></Button>
          : <span className="text-muted-foreground text-sm">That is the whole flow. Change anything above and try again.</span>}
      </footer>

      <CompanySetup open={setupOpen} onOpen={setSetupOpen} state={state} tenant={tenant} onTenant={setTenant} users={users} flags={flags}
        pendingFlag={pendingFlag} onFlag={(k, v) => void toggleFlag(k, v)} onRole={(id, r) => void api.setRoles(id, [r]).then(setState)}
        live={live} onLive={setLive} timing={timing} onRender={() => void render()} />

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

function TwoColumn({ main, rail }: { main: React.ReactNode; rail: React.ReactNode }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 overflow-x-auto">{main}</div>
      <aside className="min-w-0">{rail}</aside>
    </div>
  );
}

function PersonaStrip({ tenant, tenants, onTenant, users, userId, onUser, liveNote }: {
  tenant: string; tenants: DemoState['tenants']; onTenant: (t: string) => void; users: DemoState['users']; userId: string; onUser: (u: string) => void; liveNote?: string | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-2" data-testid="persona-strip">
      <span className="text-muted-foreground pl-1 text-sm">Signed in as</span>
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
      <span className="text-muted-foreground ml-auto flex items-center gap-2 text-sm">
        {liveNote !== undefined && <Badge variant="approval" data-testid="live-note">{liveNote}</Badge>}
        <Building2 className="size-4" aria-hidden />
        <select className="bg-background rounded-md border px-2 py-1 text-sm text-foreground" aria-label="Company" value={tenant} onChange={(e) => onTenant(e.target.value)} data-testid="tenant">
          {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </span>
    </div>
  );
}

function WidgetPicker({ widget, onWidget }: { widget: 'invoices' | 'credits'; onWidget: (w: 'invoices' | 'credits') => void }) {
  return (
    <div className="flex gap-1" role="radiogroup" aria-label="Screen">
      {(['invoices', 'credits'] as const).map((w) => (
        <Button key={w} size="sm" role="radio" aria-checked={w === widget} variant={w === widget ? 'secondary' : 'ghost'} onClick={() => onWidget(w)}>{w === 'invoices' ? 'Invoices' : 'Account credits'}</Button>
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

function CompanySetup({ open, onOpen, state, tenant, onTenant, users, flags, pendingFlag, onFlag, onRole, live, onLive, timing, onRender }: {
  open: boolean; onOpen: (o: boolean) => void; state: DemoState; tenant: string; onTenant: (t: string) => void; users: DemoState['users'];
  flags: Record<string, boolean>; pendingFlag: string | undefined; onFlag: (k: string, v: boolean) => void; onRole: (id: string, r: string) => void;
  live: boolean; onLive: (v: boolean) => void; timing: { totalMs: number; backendMs: number } | undefined; onRender: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpen}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Company setup</DialogTitle>
          <DialogDescription>What the company already runs: its people and roles (IdP and policy engine) and its feature flags. Cordon reads these live.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 text-sm">
          <label className="flex items-center justify-between gap-2">
            <span className="font-medium">Company</span>
            <select className="bg-background rounded-md border px-2 py-1" value={tenant} onChange={(e) => onTenant(e.target.value)} data-testid="setup-tenant">
              {state.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <section className="grid gap-2">
            <h2 className="font-medium">People and roles</h2>
            {users.map((u) => (
              <div key={u.id} className="flex items-center justify-between gap-2">
                <span>{u.name}</span>
                <select className="bg-background rounded-md border px-2 py-1" value={u.roles[0] ?? ''} onChange={(e) => onRole(u.id, e.target.value)} aria-label={`${u.name}'s role`} data-testid={`setup-role-${u.id}`}>
                  {state.roles.map((r) => <option key={r} value={r}>{roleLabel[r] ?? r}</option>)}
                </select>
              </div>
            ))}
          </section>
          <section className="grid gap-2">
            <h2 className="font-medium">Feature flags</h2>
            {Object.entries(flags).map(([k, v]) => (
              <label key={k} className="flex items-center justify-between gap-2">
                <code>{k}</code>
                <span className="flex items-center gap-2">
                  {pendingFlag === k && <Badge variant="mono" data-testid={`flag-pending-${k}`}><LoaderCircle className="animate-spin" /> reaching the flag service</Badge>}
                  <Switch checked={v} disabled={pendingFlag !== undefined} onCheckedChange={(on) => onFlag(k, on)} data-testid={`flag-${k}`} />
                </span>
              </label>
            ))}
          </section>
          <section className="grid gap-2 border-t pt-4">
            <label className="flex items-center justify-between gap-2" title="When on, Cordon pushes flag, policy and rule changes to open screens, so a button that is no longer allowed disappears by itself.">
              <span>Update open screens when something changes</span>
              <Switch checked={live} onCheckedChange={onLive} data-testid="live-switch" />
            </label>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground text-xs">{timing === undefined ? '' : `Last request: Cordon ${(timing.totalMs - timing.backendMs).toFixed(1)} ms, backend ${timing.backendMs.toFixed(1)} ms`}</span>
              <Button size="sm" variant="outline" onClick={onRender} data-testid="render"><RefreshCw /> Send the request again</Button>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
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
      <AdminConsole key={who} token={token} />
    </div>
  );
}

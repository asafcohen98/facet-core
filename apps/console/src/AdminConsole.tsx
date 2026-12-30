// The Cordon console: the vendor's backoffice for the smart UI components it ships to its customers. Its
// staff sign in with the vendor's IdP and see, per customer, how much is used and what was stopped (counts
// only), who sees what by role, the rules and their history, whether every integration answers, and a
// report for the people who decide. Customer data stays with the customer: approvals and the "what they
// saw" log live in the vendor's own app, for the customer's own admin (<CordonApprovals>, <CordonActivity>).
// Everything goes through the proxy's /v1/admin routes with the admin's own token.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, CircleDashed, ListChecks, Download, Plus, FileCog, FileText, GitPullRequestArrow, History, LayoutDashboard, LogOut, Plug, Printer,
  RefreshCw, ShieldAlert, ShieldCheck, Users, XCircle, AppWindow, Layers, Activity,
} from 'lucide-react';
import {
  Avatar, AvatarFallback, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CordonWordmark, Dialog, DialogContent, DialogTitle,
  DialogTrigger, Field, FieldLabel, Item, ItemActions, ItemContent, SidebarSeparator, initials,
  ItemDescription, ItemGroup, ItemMedia, ItemTitle, NativeSelect, Progress, Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsList, TabsTrigger, Textarea,
  Input, cn,
} from '@facet/ui';
import { CodeBlock, EmptyState, ErrorAlert, ResultMessage } from './components/feedback';
import { PageHeader } from './components/page-header';
import { StatCard, StatGrid } from './components/stat-card';
import { ScoreHeadline, ScoreMeter } from './components/scorecard';
import { CardsSkeleton, ShellSkeleton } from './components/loading';
import { HealthBadge } from './components/status';
import { ActivityPage } from './ActivityPage';
import { ConnectWidget } from './ConnectWidget';
import { StackPage } from './StackPage';
import { WidgetsPage } from './WidgetsPage';
import { adminApi, api, type AgentHost, type StackView, type AdminMe, type Governance, type Health, type PilotOverview, type PolicyView } from './api';

const MANIFEST_LOG = '_cordon';
const tenantName = (t: string) => (t === MANIFEST_LOG ? 'Rule changes' : t);
const at = (iso: string) => (iso === '' ? 'at start-up' : new Date(iso).toLocaleString());
const day = (iso: string | undefined) => (iso === undefined ? '' : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
/** The p95 Cordon may add to a screen for the pilot to pass. */
const LATENCY_TARGET_MS = 50;

type PageId = 'stack' | 'logs' | 'setup' | 'overview' | 'access' | 'rules' | 'widgets' | 'integrations' | 'report';
/**
 * In this order, the first page a person may open is where they land. `group` sets where it sits in the
 * sidebar: 0 how the pilot goes, 1 what people see and may do, 2 how the install is wired.
 */
const PAGES: { id: PageId; label: string; group: 0 | 1 | 2; icon: React.ComponentType<{ className?: string }>; allowed: (me: AdminMe) => boolean }[] = [
  { id: 'overview', label: 'Overview', group: 0, icon: LayoutDashboard, allowed: (me) => me.can.readUsage },
  { id: 'stack', label: 'Stack', group: 2, icon: Layers, allowed: (me) => me.can.readAllTenants || me.can.propose || me.can.approve },
  { id: 'setup', label: 'Setup', group: 2, icon: ListChecks, allowed: (me) => me.can.readUsage },
  { id: 'logs', label: 'Logs', group: 0, icon: Activity, allowed: (me) => me.can.readAllTenants || me.can.propose || me.can.approve },
  { id: 'access', label: 'Access by role', group: 1, icon: Users, allowed: () => true },
  { id: 'rules', label: 'Rules', group: 1, icon: FileCog, allowed: (me) => me.can.propose || me.can.approve },
  { id: 'widgets', label: 'Widgets', group: 1, icon: AppWindow, allowed: (me) => me.can.propose || me.can.approve },
  { id: 'integrations', label: 'Integrations', group: 2, icon: Plug, allowed: () => true },
  { id: 'report', label: 'Pilot report', group: 0, icon: FileText, allowed: (me) => me.can.readUsage },
];

export function AdminConsole({ token, signedInAs, onSignOut, embedded = false }: {
  /** The admin's current token: from the IdP, or a demo token in the harness. */
  token: () => Promise<string>;
  signedInAs?: string;
  onSignOut?: () => void;
  /** Inside another page (the demo harness): pages as tabs, not a full-screen sidebar. */
  embedded?: boolean;
}) {
  const [me, setMe] = useState<AdminMe>();
  const [error, setError] = useState<string>();
  const [page, setPage] = useState<PageId>();
  const [tenant, setTenant] = useState<string>();
  useEffect(() => {
    setMe(undefined);
    setError(undefined);
    void (async () => {
      const r = await adminApi.me(await token());
      if (r.ok) {
        setMe(r.value);
        setTenant(r.value.tenants.includes(r.value.tenantId) ? r.value.tenantId : (r.value.tenants[0] ?? r.value.tenantId));
        setPage(PAGES.find((p) => p.allowed(r.value))?.id ?? 'integrations');
      } else setError(r.status === 401 ? 'Your sign-in has expired. Sign in again.' : r.error);
    })();
  }, [token]);

  if (error !== undefined) {
    return (
      <Card data-testid="admin-error" className="max-w-md">
        <CardHeader><CardTitle>Cordon</CardTitle><CardDescription>{error}</CardDescription></CardHeader>
        {onSignOut !== undefined && <CardContent><Button variant="outline" onClick={onSignOut}><LogOut /> Sign out</Button></CardContent>}
      </Card>
    );
  }
  if (me === undefined || page === undefined || tenant === undefined) {
    return embedded ? <EmptyState className="p-4">Checking your access…</EmptyState> : <ShellSkeleton />;
  }
  const pages = PAGES.filter((p) => p.allowed(me));
  const groups = ([0, 1, 2] as const).map((g) => pages.filter((p) => p.group === g)).filter((g) => g.length > 0);
  const tenants = me.tenants.filter((t) => t !== MANIFEST_LOG);
  const who = signedInAs ?? me.userId;
  const tenantPicker = tenants.length > 1 && (
    <NativeSelect id="admin-tenant" aria-label="Company" value={tenant} onChange={(e) => setTenant(e.target.value)} data-testid="admin-tenant">
      {tenants.map((t) => <option key={t} value={t}>{tenantName(t)}</option>)}
    </NativeSelect>
  );
  const body = (
    <div className="grid min-w-0 content-start gap-5" data-testid="admin-console">
      {page === 'overview' && <OverviewPage me={me} tenant={tenant} token={token} onGo={setPage} />}
      {page === 'stack' && <StackRead token={token} />}
      {page === 'logs' && <ActivityRead token={token} tenants={tenants} />}
      {page === 'setup' && <SetupPage me={me} tenant={tenant} token={token} onGo={setPage} />}
      {page === 'access' && <AccessPage token={token} />}
      {page === 'rules' && (
        <>
          <PageHeader title="Rules" description="The manifest in force. A change applies only when a second admin approves it, and every version can be restored." />
          <ManifestAdmin me={me} token={token} />
        </>
      )}
      {page === 'widgets' && <WidgetsWithConnect me={me} token={token} />}
      {page === 'integrations' && <IntegrationsPage token={token} />}
      {page === 'report' && <ReportPage tenant={tenant} token={token} />}
    </div>
  );

  if (embedded) {
    return (
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span data-testid="admin-who">Signed in as <span className="font-medium">{who}</span> <Badge variant="mono">{me.tenantId}</Badge></span>
          <div className="w-56">{tenantPicker}</div>
        </div>
        <Tabs value={page} onValueChange={(v) => setPage(v as PageId)}>
          <TabsList className="max-w-full justify-start overflow-x-auto">
            {pages.map((p) => <TabsTrigger key={p.id} value={p.id} data-testid={`pov-nav-${p.id}`}>{p.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {body}
      </div>
    );
  }

  return (
    <SidebarProvider>
      <Sidebar className="print:hidden">
        <SidebarHeader>
          <CordonWordmark />
          {tenantPicker !== false && <Field className="gap-1"><FieldLabel htmlFor="admin-tenant" className="text-muted-foreground text-xs font-normal">Company</FieldLabel>{tenantPicker}</Field>}
        </SidebarHeader>
        <SidebarContent>
          <nav aria-label="Console">
            <SidebarMenu>
              {groups.map((group, g) => [
                g > 0 && <SidebarSeparator key={`sep-${String(g)}`} />,
                ...group.map(({ id, label, icon: Icon }) => (
                  <SidebarMenuItem key={id}>
                    <SidebarMenuButton isActive={id === page} onClick={() => setPage(id)} aria-current={id === page ? 'page' : undefined} data-testid={`pov-nav-${id}`}>
                      <Icon />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )),
              ])}
            </SidebarMenu>
          </nav>
        </SidebarContent>
        <SidebarFooter>
          <div data-testid="admin-who" className="flex min-w-0 items-center gap-2.5">
            <Avatar><AvatarFallback>{initials(who)}</AvatarFallback></Avatar>
            <div className="min-w-0">
              <div className="truncate font-medium">{who}</div>
              <div className="text-muted-foreground truncate text-xs">{me.roles.join(', ')}{me.can.readAllTenants ? ' · every company' : ''}</div>
            </div>
          </div>
          {onSignOut !== undefined && <Button size="sm" variant="outline" className="justify-start" onClick={onSignOut} data-testid="sign-out"><LogOut /> Sign out</Button>}
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="mx-auto max-w-[1200px] px-5 py-6 md:px-8">{body}</SidebarInset>
    </SidebarProvider>
  );
}

/** Loads one admin read, again whenever the token or the key changes, and on demand. */
function useRead<T>(token: () => Promise<string>, key: string, read: (t: string) => Promise<{ ok: true; value: T } | { ok: false; error: string }>) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<string>();
  const reader = useRef(read);
  reader.current = read;
  const load = useCallback(async () => {
    const r = await reader.current(await token());
    if (r.ok) { setValue(r.value); setError(undefined); } else setError(r.error);
  }, [token, key]);
  useEffect(() => { void load(); }, [load]);
  return { value, error, load };
}

/** The pilot's success criteria, each checked against what Cordon recorded. */
function criteria(o: PilotOverview | undefined, h: Health | undefined, p: PolicyView | undefined) {
  const fields = p?.widgets.flatMap((w) => w.fields) ?? [];
  const toModel = fields.filter((f) => f.toModel).length;
  const down = h?.components.filter((c) => c.status === 'down') ?? [];
  return [
    { id: 'log', label: 'Every screen and action is in a log that verifies', met: o === undefined ? undefined : o.verify.ok && o.totals.screens > 0,
      detail: o === undefined ? '' : o.verify.ok ? `${String(o.verify.count)} entries, chain intact.` : `The chain breaks at entry ${String(o.verify.brokenAt)}.` },
    { id: 'blocks', label: 'Actions outside the rules are stopped on the server', met: o === undefined ? undefined : o.totals.blocked > 0,
      detail: o === undefined ? '' : o.totals.blocked > 0 ? `${String(o.totals.blocked)} stopped so far.` : 'None attempted yet.' },
    { id: 'model', label: 'Sensitive fields stay out of the AI model', met: p === undefined ? undefined : toModel < fields.length,
      detail: p === undefined ? '' : `${String(toModel)} of ${String(fields.length)} fields are sent to the model.` },
    { id: 'latency', label: `Cordon adds under ${String(LATENCY_TARGET_MS)} ms per screen (p95)`, met: o?.latency === undefined ? undefined : o.latency.p95 < LATENCY_TARGET_MS,
      detail: o?.latency === undefined ? 'No screens timed on this instance yet.' : `p95 ${o.latency.p95.toFixed(1)} ms over ${String(o.latency.count)} screens.` },
    { id: 'integrations', label: 'Every integration answers', met: h === undefined ? undefined : down.length === 0,
      detail: h === undefined ? '' : down.length === 0 ? `${String(h.components.length)} of ${String(h.components.length)} answer.` : `Not answering: ${down.map((c) => c.name).join(', ')}.` },
  ];
}

function Criterion({ met }: { met: boolean | undefined }) {
  if (met === undefined) return <CircleDashed className="text-muted-foreground size-4 shrink-0" aria-label="not measured yet" />;
  return met ? <CheckCircle2 className="text-allow size-4 shrink-0" aria-label="met" /> : <XCircle className="text-approval size-4 shrink-0" aria-label="not met yet" />;
}

function OverviewPage({ me, tenant, token, onGo }: { me: AdminMe; tenant: string; token: () => Promise<string>; onGo: (p: PageId) => void }) {
  const o = useRead(token, `overview:${tenant}`, (t) => adminApi.overview(t, tenant));
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  const p = useRead(token, 'policy', (t) => adminApi.policy(t));
  const v = o.value;
  const steps = setupSteps(me, h.value, v);
  const left = steps.filter((s) => s.state !== 'done').length;
  const list = criteria(v, h.value, p.value);
  const tiles = [
    { label: 'Screens served', value: v?.totals.screens },
    { label: 'Actions run', value: v?.totals.actionsRun },
    { label: 'Actions stopped', value: v?.totals.blocked },
    { label: 'People covered', value: v?.totals.people },
  ];
  return (
    <div className="grid gap-6" data-testid="pov-overview">
      <PageHeader
        title={`Pilot at ${tenantName(tenant)}`}
        description={v?.from === undefined ? 'Nothing recorded yet. The first screen an employee opens through Cordon starts the pilot.' : `From ${day(v.from)} to ${day(v.to)}, as recorded in the activity log.`}
        actions={<Button variant="outline" size="sm" onClick={() => { void o.load(); void h.load(); }}><RefreshCw /> Refresh</Button>}
      />
      {o.error !== undefined && <ErrorAlert>{o.error}</ErrorAlert>}
      {h.value !== undefined && v !== undefined && left > 0 && (
        <Item variant="outline" data-testid="pov-setup-banner">
          <ItemContent>
            <ItemTitle>Setup: {steps.length - left} of {steps.length} steps done</ItemTitle>
            <ItemDescription>Next: {steps.find((s) => s.state !== 'done')?.label}.</ItemDescription>
          </ItemContent>
          <ItemActions><Button size="sm" onClick={() => onGo('setup')}>Finish setup</Button></ItemActions>
        </Item>
      )}
      <Card className="gap-5" data-testid="pov-scorecard">
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid gap-1.5">
              <CardTitle>Success criteria</CardTitle>
              <CardDescription>What the pilot set out to show, checked against what Cordon recorded.</CardDescription>
            </div>
            {v !== undefined && h.value !== undefined && p.value !== undefined && <ScoreHeadline met={list.filter((c) => c.met === true).length} total={list.length}>met</ScoreHeadline>}
          </div>
          <ScoreMeter marks={list.map((c) => c.met)} />
        </CardHeader>
        <CardContent>
          <ul className="grid gap-x-8 gap-y-4 md:grid-cols-2" data-testid="pov-criteria">
            {list.map((c) => (
              <li key={c.id} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 text-sm">
                <span className="pt-0.5"><Criterion met={c.met} /></span>
                <div><div className="font-medium">{c.label}</div><div className="text-muted-foreground">{c.detail}</div></div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <StatGrid>
        {tiles.map((t) => <StatCard key={t.label} label={t.label} value={t.value} />)}
      </StatGrid>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>Most frequent stops</CardTitle>
              {v !== undefined && (v.verify.ok
                ? <Badge variant="allow" data-testid="pov-chain"><ShieldCheck /> log verified</Badge>
                : <Badge variant="deny" data-testid="pov-chain"><ShieldAlert /> log broken</Badge>)}
            </CardHeader>
            <CardContent>
              {v === undefined || v.topBlocks.length === 0
                ? <EmptyState>No action has been stopped yet.</EmptyState>
                : (
                  <ul className="grid divide-y text-sm">
                    {v.topBlocks.map((b) => <li key={b.rule} className="flex items-center justify-between gap-3 py-2"><code className="truncate">{b.rule}</code><span className="tabular-nums">{b.count}</span></li>)}
                  </ul>
                )}
              <p className="text-muted-foreground mt-2 text-xs">Counts only. Each entry, and what a person saw, is the customer's own: their admin reads it in your app.</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Where employees used it</CardTitle></CardHeader>
            <CardContent className="grid gap-1 text-sm">
              {v === undefined || Object.keys(v.surfaces).length === 0
                ? <EmptyState>No screens yet.</EmptyState>
                : (() => {
                  const rows = Object.entries(v.surfaces).sort((a, b) => b[1] - a[1]);
                  const top = Math.max(1, ...rows.map(([, n]) => n));
                  return rows.map(([s, n]) => (
                    <div key={s} className="grid gap-1.5 py-1">
                      <div className="flex justify-between gap-3"><span>{surfaceName(s)}</span><span className="tabular-nums">{n}</span></div>
                      <Progress value={(n / top) * 100} aria-label={surfaceName(s)} className="bg-muted h-1 [&>[data-slot=progress-indicator]]:bg-foreground/50" />
                    </div>
                  ));
                })()}
            </CardContent>
          </Card>
      </div>
    </div>
  );
}

interface SetupStep { id: string; label: string; state: 'done' | 'attention' | 'todo'; detail: string; fix?: string }

/** Where a pilot install stands: sign-in, admin roles, each integration, then real use. */
function setupSteps(me: AdminMe, h: Health | undefined, o: PilotOverview | undefined): SetupStep[] {
  const fixes: Record<string, string> = {
    identity: 'Set CORDON_OIDC_ISSUER, CORDON_OIDC_JWKS_URL and CORDON_OIDC_AUDIENCE from your IdP.',
    policy: 'Set CORDON_POLICY_PROVIDER=opa (CORDON_OPA_URL) or webhook (CORDON_POLICY_WEBHOOK_URL).',
    flags: 'Set CORDON_FLAG_PROVIDER and its address (CORDON_FLAGS_HTTP_URL, or a flagd file or service).',
    backend: 'Set CORDON_BACKEND_URL and CORDON_BACKEND_OPENAPI so Cordon can reach your API.',
    audit: 'Set FACET_STORE=postgres and DATABASE_URL, so the log survives a restart.',
    keys: 'Mount a signing key pair and set CORDON_SIGNING_KEY, or keep /app/.facet on a volume.',
  };
  const admins = me.can.propose || me.can.approve;
  const steps: SetupStep[] = [
    { id: 'signin', label: 'Admins sign in with the company account', state: 'done', detail: `You are signed in with your company account.` },
    { id: 'roles', label: 'Admin rights come from your roles', state: admins ? 'done' : 'attention',
      detail: admins ? 'Your roles let you change the rules.' : 'Your roles let you read the log, but nobody you can see may change the rules yet.',
      fix: 'Give one admin cordon:manifest.propose and another cordon:manifest.approve in your policy engine or IdP role map.' },
    ...(h?.components ?? []).map((c): SetupStep => ({
      id: c.id, label: `${c.name} connected`, state: c.status === 'ok' ? 'done' : c.status === 'warn' ? 'attention' : 'todo', detail: `${c.kind}. ${c.detail}`,
      ...(fixes[c.id] === undefined ? {} : { fix: fixes[c.id] }),
    })),
    { id: 'first-screen', label: 'An employee opens a screen through Cordon', state: (o?.totals.screens ?? 0) > 0 ? 'done' : 'todo',
      detail: (o?.totals.screens ?? 0) > 0 ? `${String(o?.totals.screens ?? 0)} screens served so far.` : 'Nothing served yet.',
      fix: 'Add Cordon\'s MCP address as a connector in Claude, or embed a screen in your app with the SDK (docs/pilot-install.md).' },
    { id: 'first-action', label: 'An action goes through the Action Gate', state: (o?.totals.actionsRun ?? 0) + (o?.totals.blocked ?? 0) > 0 ? 'done' : 'todo',
      detail: (o?.totals.actionsRun ?? 0) + (o?.totals.blocked ?? 0) > 0 ? `${String(o?.totals.actionsRun ?? 0)} run, ${String(o?.totals.blocked ?? 0)} stopped.` : 'No action yet.',
      fix: 'Have an employee use an action on a screen, such as a refund.' },
  ];
  return steps;
}

function SetupPage({ me, tenant, token, onGo }: { me: AdminMe; tenant: string; token: () => Promise<string>; onGo: (p: PageId) => void }) {
  const o = useRead(token, `overview:${tenant}`, (t) => adminApi.overview(t, tenant));
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  const steps = setupSteps(me, h.value, o.value);
  const done = steps.filter((s) => s.state === 'done').length;
  return (
    <>
      <PageHeader
        title="Setup"
        description="Where this install stands. Each step is checked against the running system; fix the ones that are open, then check again."
        actions={<Button variant="outline" size="sm" onClick={() => { void h.load(); void o.load(); }} data-testid="pov-setup-refresh"><RefreshCw /> Check again</Button>}
      />
      <Card className="gap-3 px-5 py-4" data-testid="pov-setup">
        <div className="text-sm"><span className="font-medium" data-testid="pov-setup-progress">{done} of {steps.length} steps done</span></div>
        <Progress value={(done / Math.max(1, steps.length)) * 100} aria-label="Setup steps done" className="bg-muted h-1.5 [&>[data-slot=progress-indicator]]:bg-allow" />
      </Card>
      <ItemGroup className="gap-2">
        {steps.map((s, i) => (
          <Item key={s.id} variant="outline" size={s.state === 'done' ? 'sm' : 'default'} role="listitem" data-state={s.state}
            className="flex-nowrap items-start data-[state=attention]:border-approval/50 data-[state=todo]:border-foreground/25" data-testid={`pov-step-${s.id}`}>
            <ItemMedia className={cn('size-7 rounded-full border text-xs tabular-nums', s.state === 'done' && 'border-allow/50 text-allow', s.state === 'attention' && 'border-approval text-approval')}>
              {s.state === 'done' ? <CheckCircle2 className="size-4" aria-label="done" /> : i + 1}
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {s.label}
                {s.state === 'attention' && <Badge variant="approval">needs attention</Badge>}
                {s.state === 'todo' && <Badge variant="mono">to do</Badge>}
              </ItemTitle>
              <ItemDescription className={cn(s.state === 'done' && 'text-xs')}>{s.detail}</ItemDescription>
              {s.state !== 'done' && s.fix !== undefined && <div><span className="font-medium">How: </span>{s.fix}</div>}
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
      <p className="text-muted-foreground text-sm">Before starting Cordon, the same checks run from the command line: <code>docker compose run --rm check</code>. <Button variant="link" className="h-auto p-0" onClick={() => onGo('integrations')}>See each integration</Button></p>
    </>
  );
}

const surfaceName = (s: string) => ({ mcp: 'Claude and other MCP hosts', embed: "The company's own app (SDK)", console: 'Cordon console', admin: 'Admin console', api: 'API' } as Record<string, string>)[s] ?? s;

const roleName = (r: string) => r.split('_').map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
const decisionWords: Record<string, string> = { allow: 'runs', approval: 'needs approval', block: 'is blocked', backend: 'the backend decides' };

function Treatment({ seen, otherwise }: { seen: boolean; otherwise: 'mask' | 'hide' }) {
  if (seen) return <Badge variant="allow">shown</Badge>;
  return otherwise === 'mask' ? <Badge variant="redacted">masked</Badge> : <Badge variant="deny">hidden</Badge>;
}

function AccessPage({ token }: { token: () => Promise<string> }) {
  const p = useRead(token, 'policy', (t) => adminApi.policy(t));
  const v = p.value;
  return (
    <>
      <PageHeader title="Access by role" description="What each role sees and may do, read from the rules in force. Roles come from the company's sign-in provider or policy engine." />
      {p.error !== undefined && <ErrorAlert>{p.error}</ErrorAlert>}
      {v === undefined && p.error === undefined && <CardsSkeleton count={2} columns={1} />}
      {v?.widgets.map((w) => (
        <Card key={w.id} className="min-w-0" data-testid={`pov-access-${w.id}`}>
          <CardHeader><CardTitle>{w.title}</CardTitle></CardHeader>
          <CardContent className="grid gap-5">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Field</TableHead>{v.roles.map((r) => <TableHead key={r}>{roleName(r)}</TableHead>)}<TableHead>Any other role</TableHead><TableHead>AI model</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {w.fields.map((f) => (
                  <TableRow key={f.key}>
                    <TableCell>{f.label}</TableCell>
                    {v.roles.map((r) => {
                      const seen = f.roles === undefined || f.roles.includes(r);
                      return <TableCell key={r}><Treatment seen={seen} otherwise={f.otherwise} /></TableCell>;
                    })}
                    <TableCell><Treatment seen={f.roles === undefined} otherwise={f.otherwise} /></TableCell>
                    <TableCell>{f.toModel ? <Badge variant="mono">sent</Badge> : <span className="text-muted-foreground">not sent</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {w.actions.length > 0 && (
              <ItemGroup className="gap-3">
                {w.actions.map((a) => (
                  <Item key={a.id} variant="outline" size="sm" role="listitem" className="block">
                    <ItemTitle>{a.label}</ItemTitle>
                    <ItemDescription>
                      Offered to {a.requires.roles === undefined ? 'everyone who sees the screen' : a.requires.roles.map(roleName).join(', ')}
                      {a.requires.permission === undefined ? '' : `, with the ${a.requires.permission} permission`}
                      {a.requires.flag === undefined ? '' : `, while the ${a.requires.flag} flag is on`}.
                    </ItemDescription>
                    <ol className="mt-1 grid gap-1">
                      {a.rules.map((r) => <li key={r.id}><span className="font-medium">{decisionWords[r.decision] ?? r.decision}:</span> {r.reason}{r.approvers === undefined ? '' : ` Approved by ${r.approvers.map(roleName).join(', ')}.`}</li>)}
                      <li className="text-muted-foreground">Otherwise it {decisionWords[a.otherwise] ?? a.otherwise}.</li>
                    </ol>
                  </Item>
                ))}
              </ItemGroup>
            )}
          </CardContent>
        </Card>
      ))}
    </>
  );
}

function WidgetsWithConnect({ me, token }: { me: AdminMe; token: () => Promise<string> }) {
  const s = useRead(token, 'stack', (t) => adminApi.stack(t));
  return (
    <WidgetsPage token={token} connect={me.can.propose ? (
      <Dialog>
        <DialogTrigger asChild><Button size="sm" data-testid="connect-widget-open"><Plus /> Connect a widget</Button></DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-4rem)] p-0 sm:max-w-3xl" showClose>
          <DialogTitle className="sr-only">Connect a widget</DialogTitle>
          <ConnectWidget className="border-0 bg-transparent" token={token} stack={s.value} canPropose={me.can.propose} />
        </DialogContent>
      </Dialog>
    ) : undefined} />
  );
}

function ActivityRead({ token, tenants }: { token: () => Promise<string>; tenants: readonly string[] }) {
  const s = useRead(token, 'stack', (t) => adminApi.stack(t));
  return <ActivityPage token={token} tenants={tenants} stack={s.value} />;
}

function StackRead({ token }: { token: () => Promise<string> }) {
  const s = useRead(token, 'stack', (t) => adminApi.stack(t));
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  return (
    <>
      {s.error !== undefined && <ErrorAlert>{s.error}</ErrorAlert>}
      <StackPage stack={s.value} health={h.value} token={token} onReload={() => { void s.load(); void h.load(); }} />
    </>
  );
}

const HOSTS: { id: AgentHost; name: string }[] = [{ id: 'claude', name: 'Claude' }, { id: 'chatgpt', name: 'ChatGPT' }, { id: 'copilot', name: 'Microsoft Copilot' }, { id: 'cursor', name: 'Cursor' }];

/** Where the vendor's customers reach Cordon from their AI hosts, and where each customer's log also goes. */
function AgentsAndCollectors({ stack }: { stack: StackView }) {
  const hosts = stack.agents.hosts.length === 0 ? HOSTS : HOSTS.filter((h) => stack.agents.hosts.includes(h.id));
  const address = stack.agents.mcpUrl;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card data-testid="integrations-agents">
        <CardHeader>
          <CardTitle>AI hosts</CardTitle>
          <CardDescription>Your customers add Cordon as a custom MCP connector in their AI host, with the address below. Each person then signs in with your sign-in, and sees only what their role allows.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <div className="grid gap-1">
            <span className="text-muted-foreground">MCP server</span>
            {address === undefined
              ? <span>Not set yet. Add <code>agents.mcpUrl</code> to cordon.yaml (where your customers reach Cordon's MCP server).</span>
              : <CodeBlock className="px-2 py-1 break-all whitespace-pre-wrap" data-testid="integrations-mcp-url">{address}</CodeBlock>}
          </div>
          <ul className="flex flex-wrap gap-2">{hosts.map((h) => <li key={h.id}><Badge variant="mono">{h.name}</Badge></li>)}</ul>
        </CardContent>
      </Card>
      <Card data-testid="integrations-collectors">
        <CardHeader>
          <CardTitle>Customers' collectors</CardTitle>
          <CardDescription>Each customer's activity log can also go, signed, to its own collector (SIEM) as it is written. Set them under <code>audit.webhooks</code> in cordon.yaml.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {stack.collectors.length === 0
            ? <EmptyState>None yet: every log is kept in Cordon only.</EmptyState>
            : <ul className="flex flex-wrap gap-2">{stack.collectors.map((t) => <li key={t}><Badge variant="allow">{t}</Badge></li>)}</ul>}
        </CardContent>
      </Card>
    </div>
  );
}

function IntegrationsPage({ token }: { token: () => Promise<string> }) {
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  const s = useRead(token, 'stack', (t) => adminApi.stack(t));
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Cordon keeps no users or flags of its own. It reads them live from what the company already runs. Each part is checked now."
        actions={<Button variant="outline" size="sm" onClick={() => void h.load()} data-testid="pov-health-refresh"><RefreshCw /> Check again</Button>}
      />
      {h.error !== undefined && <ErrorAlert>{h.error}</ErrorAlert>}
      {h.value === undefined && h.error === undefined && <CardsSkeleton count={4} />}
      <div className="grid gap-3 md:grid-cols-2" data-testid="pov-health">
        {h.value?.components.map((c) => (
          <Card key={c.id} data-testid={`pov-health-${c.id}`}>
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div className="grid gap-1"><CardTitle>{c.name}</CardTitle><CardDescription>{c.kind}</CardDescription></div>
              <HealthBadge status={c.status} />
            </CardHeader>
            <CardContent className="text-muted-foreground text-sm">{c.detail}</CardContent>
          </Card>
        ))}
      </div>
      {h.value !== undefined && <p className="text-muted-foreground text-xs">Checked {at(h.value.checkedAt)}.</p>}
      {s.value !== undefined && <AgentsAndCollectors stack={s.value} />}
    </>
  );
}

function ReportPage({ tenant, token }: { tenant: string; token: () => Promise<string> }) {
  const o = useRead(token, `overview:${tenant}`, (t) => adminApi.overview(t, tenant));
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  const p = useRead(token, 'policy', (t) => adminApi.policy(t));
  const v = o.value;
  const list = criteria(v, h.value, p.value);
  const met = list.filter((c) => c.met === true).length;
  const download = () => {
    const blob = new Blob([JSON.stringify({ tenant, generatedAt: new Date().toISOString(), overview: v, criteria: list, integrations: h.value, rules: p.value }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `cordon-pilot-${tenant}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <>
      <PageHeader
        title="Pilot report"
        description="A summary to share with the people who decide. Every number comes from the activity log, which anyone with access can verify."
        actions={<><Button size="sm" variant="outline" onClick={download} data-testid="pov-report-json"><Download /> Download data</Button><Button size="sm" onClick={() => window.print()}><Printer /> Print or save as PDF</Button></>}
      />
      <Card role="article" className="gap-6 p-6" data-testid="pov-report">
        <header className="grid gap-1">
          <h2 className="text-xl font-semibold">Cordon pilot at {tenantName(tenant)}</h2>
          <p className="text-muted-foreground text-sm">{v?.from === undefined ? 'No activity recorded yet.' : `${day(v.from)} to ${day(v.to)}`}</p>
        </header>
        <section className="grid gap-2">
          <h3 className="font-medium">Result</h3>
          <p className="text-sm" data-testid="pov-report-result">{met} of {list.length} success criteria met.</p>
          <ScoreMeter marks={list.map((c) => c.met)} className="max-w-sm" />
          <ul className="grid gap-2">
            {list.map((c) => <li key={c.id} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 text-sm"><span className="pt-0.5"><Criterion met={c.met} /></span><span>{c.label}. <span className="text-muted-foreground">{c.detail}</span></span></li>)}
          </ul>
        </section>
        {v !== undefined && (
          <section className="grid gap-2">
            <h3 className="font-medium">In numbers</h3>
            <StatGrid className="lg:grid-cols-3">
              <StatCard label="Screens served" value={v.totals.screens} />
              <StatCard label="Actions run" value={v.totals.actionsRun} />
              <StatCard label="Actions stopped" value={v.totals.blocked} />
              <StatCard label="Sent for approval" value={v.totals.approvalsRequested} />
              <StatCard label="People covered" value={v.totals.people} />
              <StatCard label="Cordon time per screen (p95)" value={v.latency === undefined ? 'not measured' : `${v.latency.p95.toFixed(1)} ms`} />
            </StatGrid>
          </section>
        )}
        {h.value !== undefined && (
          <section className="grid gap-2">
            <h3 className="font-medium">Connected to</h3>
            <ul className="grid divide-y rounded-md border text-sm">
              {h.value.components.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span>{c.name}: <span className="text-muted-foreground">{c.kind}</span></span>
                  <HealthBadge status={c.status === 'down' ? 'down' : 'ok'} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {v !== undefined && (
          <section className="grid gap-1 text-sm">
            <h3 className="font-medium">How to check these numbers</h3>
            <p className="text-muted-foreground">Each entry in the activity log carries the hash of the one before it, so a changed or deleted entry shows up when the chain is verified. The log for {tenantName(tenant)} has {v.verify.count} entries{v.verify.ok ? ' and verifies.' : `, and breaks at entry ${String(v.verify.brokenAt)}.`}</p>
          </section>
        )}
      </Card>
    </>
  );
}

function ManifestAdmin({ me, token }: { me: AdminMe; token: () => Promise<string> }) {
  const [gov, setGov] = useState<Governance>();
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  const refresh = useCallback(async () => {
    const t = await token();
    const g = await api.governance(t);
    setGov(g);
    setText((await adminApi.manifestText(t, g.current)) ?? '');
  }, [token]);
  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (step: (t: string) => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    const r = await step(await token());
    setMessage(r.ok ? { ok: true, text: done } : { ok: false, text: r.error });
    await refresh();
  };
  const propose = async () => {
    const r = await api.propose(await token(), text, note);
    setMessage(r.ok ? { ok: true, text: 'Proposed. Another admin has to approve it before it applies.' } : { ok: false, text: r.problems.join(' · ') });
    if (r.ok) setNote('');
    await refresh();
  };

  const pending = gov?.proposals.filter((p) => p.status === 'pending') ?? [];
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="admin-manifest">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FileText className="size-4" /> Manifest in force</CardTitle>
          <CardDescription>Edit and propose. A change applies only when a second admin approves it.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          <Textarea className="field-sizing-fixed h-[480px] resize-y font-mono text-xs md:text-xs" value={text} onChange={(e) => setText(e.target.value)} readOnly={!me.can.propose} aria-label="Manifest YAML" data-testid="admin-manifest-text" />
          {me.can.propose && (
            <div className="flex flex-wrap items-center gap-2">
              <Input className="h-8 min-w-0 flex-1" placeholder="Why this change (shown to the approver)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} aria-label="Reason" />
              <Button size="sm" onClick={() => void propose()} data-testid="admin-propose">Propose change</Button>
            </div>
          )}
          {message !== undefined && <ResultMessage ok={message.ok} data-testid="admin-manifest-result">{message.text}</ResultMessage>}
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><GitPullRequestArrow className="size-4" /> Waiting for review</CardTitle></CardHeader>
          <CardContent className="grid gap-3 text-xs">
            {pending.length === 0 && <EmptyState className="text-xs">No change is waiting for review.</EmptyState>}
            {pending.map((p) => {
              const mine = p.proposedBy === me.userId;
              return (
                <Item key={p.id} variant="outline" size="sm" className="grid gap-2 text-xs" data-testid="admin-proposal">
                  <div>Proposed by {p.proposedBy} at {at(p.proposedAt)}</div>
                  {p.note !== '' && <p className="italic">“{p.note}”</p>}
                  <ul className="grid gap-1">{p.changes.map((c) => <li key={c.path} className="break-all"><code>{c.path}</code> <span className="text-muted-foreground">{c.change}</span></li>)}</ul>
                  {me.can.approve && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" disabled={mine} onClick={() => void run((t) => api.decideProposal(t, p.id, 'approve'), 'Approved. The next render and action use it.')} data-testid="admin-approve">Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => void run((t) => api.decideProposal(t, p.id, 'reject'), 'Rejected.')}>Reject</Button>
                      {mine && <span className="text-muted-foreground">You proposed this, so someone else approves it.</span>}
                    </div>
                  )}
                </Item>
              );
            })}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><History className="size-4" /> Versions</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-xs">
            {(gov?.versions ?? []).map((v) => (
              <Item key={`${v.hash}-${v.at}`} variant="outline" size="xs" className="justify-between text-xs">
                <span><code>{v.hash.slice(0, 12)}</code> · {v.via} by {v.by} {at(v.at)}</span>
                {v.hash === gov?.current
                  ? <Badge variant="allow">in force</Badge>
                  : me.can.approve && <Button size="sm" variant="outline" onClick={() => void run((t) => api.rollback(t, v.hash), 'Restored that version.')}>Restore</Button>}
              </Item>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

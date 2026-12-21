// The Cordon console a company runs during a pilot (and after it): its admins sign in with the company's
// IdP and see, for their own tenant (or every tenant, with the all-tenants permission), how the pilot is
// going, what waits for approval, the "what they saw" log, who sees what by role, the rules and their
// history, whether every integration answers, and a report to hand to the people who decide. Everything goes
// through the proxy's /v1/admin routes with the admin's own token; nothing here is demo-only.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, CircleDashed, ListChecks, Download, FileCog, FileText, GitPullRequestArrow, History, Inbox, LayoutDashboard, LogOut, Plug, Printer,
  RefreshCw, ScrollText, ShieldAlert, ShieldCheck, Users, XCircle,
} from 'lucide-react';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CordonWordmark, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  Tabs, TabsList, TabsTrigger, cn,
} from '@facet/ui';
import { adminApi, api, type AdminMe, type Approval, type AuditEntry, type AuditPage, type Governance, type Health, type OpenedSnapshot, type PilotOverview, type PolicyView } from './api';
import { outcomeLabel, outcomeVariant } from './outcomes';

const MANIFEST_LOG = '_cordon';
const tenantName = (t: string) => (t === MANIFEST_LOG ? 'Rule changes' : t);
const at = (iso: string) => (iso === '' ? 'at start-up' : new Date(iso).toLocaleString());
const day = (iso: string | undefined) => (iso === undefined ? '' : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
/** The p95 Cordon may add to a screen for the pilot to pass. */
const LATENCY_TARGET_MS = 50;

type PageId = 'setup' | 'overview' | 'approvals' | 'activity' | 'access' | 'rules' | 'integrations' | 'report';
const PAGES: { id: PageId; label: string; icon: React.ComponentType<{ className?: string }>; allowed: (me: AdminMe) => boolean }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, allowed: (me) => me.can.readAudit },
  { id: 'setup', label: 'Setup', icon: ListChecks, allowed: (me) => me.can.readAudit },
  { id: 'approvals', label: 'Approvals', icon: Inbox, allowed: () => true },
  { id: 'activity', label: 'Activity log', icon: ScrollText, allowed: (me) => me.can.readAudit },
  { id: 'access', label: 'Access by role', icon: Users, allowed: () => true },
  { id: 'rules', label: 'Rules', icon: FileCog, allowed: (me) => me.can.propose || me.can.approve },
  { id: 'integrations', label: 'Integrations', icon: Plug, allowed: () => true },
  { id: 'report', label: 'Pilot report', icon: FileText, allowed: (me) => me.can.readAudit },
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
  if (me === undefined || page === undefined || tenant === undefined) return <p className="text-muted-foreground p-4 text-sm">Checking your access…</p>;
  const pages = PAGES.filter((p) => p.allowed(me));
  const tenants = me.tenants.filter((t) => t !== MANIFEST_LOG);
  const who = signedInAs ?? me.userId;
  const tenantPicker = tenants.length > 1 && (
    <select className="bg-background w-full rounded-md border px-2 py-1.5 text-sm" aria-label="Company" value={tenant} onChange={(e) => setTenant(e.target.value)} data-testid="admin-tenant">
      {tenants.map((t) => <option key={t} value={t}>{tenantName(t)}</option>)}
    </select>
  );
  const body = (
    <div className="grid min-w-0 content-start gap-5" data-testid="admin-console">
      {page === 'overview' && <OverviewPage me={me} tenant={tenant} token={token} onGo={setPage} />}
      {page === 'setup' && <SetupPage me={me} tenant={tenant} token={token} onGo={setPage} />}
      {page === 'approvals' && <ApprovalsPage token={token} />}
      {page === 'activity' && (
        <>
          <PageHeader
            title="Activity log"
            description="Every screen, action, approval and rule change, newest first. Opening what a person saw, and exporting the log, are recorded in the same log."
            action={<ExportLog tenant={tenant} token={token} />}
          />
          <AuditLog key={tenant} tenant={tenant} token={token} />
        </>
      )}
      {page === 'access' && <AccessPage token={token} />}
      {page === 'rules' && (
        <>
          <PageHeader title="Rules" description="The manifest in force. A change applies only when a second admin approves it, and every version can be restored." />
          <ManifestAdmin me={me} token={token} />
        </>
      )}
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
    <div className="min-h-screen md:grid md:grid-cols-[236px_minmax(0,1fr)]">
      <aside className="bg-card/40 flex flex-col gap-4 border-b p-3 md:sticky md:top-0 md:h-screen md:border-r md:border-b-0 md:p-4 print:hidden">
        <CordonWordmark />
        {tenantPicker !== false && <label className="grid gap-1 text-xs"><span className="text-muted-foreground">Company</span>{tenantPicker}</label>}
        <nav aria-label="Console" className="flex gap-1 overflow-x-auto md:grid md:overflow-visible">
          {pages.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => setPage(id)} aria-current={id === page ? 'page' : undefined} data-testid={`pov-nav-${id}`}
              className={cn('flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
                id === page ? 'bg-accent text-foreground font-medium' : 'text-muted-foreground hover:text-foreground hover:bg-accent/60')}>
              <Icon className="size-4 shrink-0" />
              <span className="whitespace-nowrap">{label}</span>
            </button>
          ))}
        </nav>
        <div className="mt-auto grid gap-2 border-t pt-3 text-sm">
          <div data-testid="admin-who" className="min-w-0">
            <div className="truncate font-medium">{who}</div>
            <div className="text-muted-foreground truncate text-xs">{me.roles.join(', ')}{me.can.readAllTenants ? ' · every company' : ''}</div>
          </div>
          {onSignOut !== undefined && <Button size="sm" variant="outline" className="justify-start" onClick={onSignOut} data-testid="sign-out"><LogOut /> Sign out</Button>}
        </div>
      </aside>
      <main className="mx-auto w-full max-w-[1200px] px-5 py-6 md:px-8">{body}</main>
    </div>
  );
}

/** Downloads the tenant's whole log for its records or SIEM; the NDJSON file ends with the chain head signed by Cordon. */
function ExportLog({ tenant, token }: { tenant: string; token: () => Promise<string> }) {
  const [busy, setBusy] = useState<'ndjson' | 'csv' | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const run = async (format: 'ndjson' | 'csv') => {
    setBusy(format);
    setNote(undefined);
    const r = await adminApi.exportAudit(await token(), tenant, format);
    setBusy(undefined);
    if (!r.ok) return setNote(r.error);
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = r.name;
    a.click();
    URL.revokeObjectURL(url);
    setNote(`Exported ${String(r.count)} entries. Chain head ${r.head.slice(0, 12)}…`);
  };
  return (
    <div className="grid justify-items-end gap-1">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={() => void run('ndjson')} data-testid="export-ndjson"><Download /> Export JSON</Button>
        <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={() => void run('csv')} data-testid="export-csv"><Download /> Export CSV</Button>
      </div>
      {note !== undefined && <p className="text-muted-foreground text-xs" data-testid="export-note">{note}</p>}
    </div>
  );
}

function PageHeader({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-muted-foreground max-w-[80ch] text-sm">{description}</p>
      </div>
      {action}
    </header>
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
        action={<Button variant="outline" size="sm" onClick={() => { void o.load(); void h.load(); }}><RefreshCw /> Refresh</Button>}
      />
      {o.error !== undefined && <p className="text-deny text-sm">{o.error}</p>}
      {h.value !== undefined && v !== undefined && left > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4" data-testid="pov-setup-banner">
          <div className="grid gap-1">
            <div className="font-medium">Setup: {steps.length - left} of {steps.length} steps done</div>
            <div className="text-muted-foreground text-sm">Next: {steps.find((s) => s.state !== 'done')?.label}.</div>
          </div>
          <Button size="sm" onClick={() => onGo('setup')}>Finish setup</Button>
        </div>
      )}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Totals">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border p-4">
            <div className="text-3xl font-semibold tabular-nums">{t.value ?? '–'}</div>
            <div className="text-muted-foreground text-sm">{t.label}</div>
          </div>
        ))}
      </section>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Success criteria</CardTitle>
            <CardDescription>What the pilot set out to show, checked against what Cordon recorded.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-3" data-testid="pov-criteria">
              {list.map((c) => (
                <li key={c.id} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 text-sm">
                  <span className="pt-0.5"><Criterion met={c.met} /></span>
                  <div><div className="font-medium">{c.label}</div><div className="text-muted-foreground">{c.detail}</div></div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>Most frequent stops</CardTitle>
              {v !== undefined && (v.verify.ok
                ? <Badge variant="allow" data-testid="pov-chain"><ShieldCheck /> log verified</Badge>
                : <Badge variant="deny" data-testid="pov-chain"><ShieldAlert /> log broken</Badge>)}
            </CardHeader>
            <CardContent>
              {v === undefined || v.topBlocks.length === 0
                ? <p className="text-muted-foreground text-sm">No action has been stopped yet.</p>
                : (
                  <ul className="grid divide-y text-sm">
                    {v.topBlocks.map((b) => <li key={b.rule} className="flex items-center justify-between gap-3 py-2"><code className="truncate">{b.rule}</code><span className="tabular-nums">{b.count}</span></li>)}
                  </ul>
                )}
              <Button variant="link" className="mt-2 h-auto p-0" onClick={() => onGo('activity')}>Open the activity log</Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Where employees used it</CardTitle></CardHeader>
            <CardContent className="grid gap-1 text-sm">
              {v === undefined || Object.keys(v.surfaces).length === 0
                ? <p className="text-muted-foreground">No screens yet.</p>
                : Object.entries(v.surfaces).sort((a, b) => b[1] - a[1]).map(([s, n]) => <div key={s} className="flex justify-between gap-3"><span>{surfaceName(s)}</span><span className="tabular-nums">{n}</span></div>)}
            </CardContent>
          </Card>
        </div>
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
        action={<Button variant="outline" size="sm" onClick={() => { void h.load(); void o.load(); }} data-testid="pov-setup-refresh"><RefreshCw /> Check again</Button>}
      />
      <div className="grid gap-2" data-testid="pov-setup">
        <div className="text-sm"><span className="font-medium" data-testid="pov-setup-progress">{done} of {steps.length} steps done</span></div>
        <div className="bg-muted h-1.5 overflow-hidden rounded-full" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
          <div className="bg-allow h-full" style={{ width: `${String(Math.round((done / Math.max(1, steps.length)) * 100))}%` }} />
        </div>
      </div>
      <ol className="grid gap-3">
        {steps.map((s, i) => (
          <li key={s.id} className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 rounded-lg border p-4" data-testid={`pov-step-${s.id}`}>
            <span className={cn('flex size-7 items-center justify-center rounded-full border text-xs tabular-nums', s.state === 'done' && 'border-allow text-allow', s.state === 'attention' && 'border-approval text-approval')}>
              {s.state === 'done' ? <CheckCircle2 className="size-4" aria-label="done" /> : i + 1}
            </span>
            <div className="grid gap-1 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{s.label}</span>
                {s.state === 'attention' && <Badge variant="approval">needs attention</Badge>}
                {s.state === 'todo' && <Badge variant="mono">to do</Badge>}
              </div>
              <div className="text-muted-foreground">{s.detail}</div>
              {s.state !== 'done' && s.fix !== undefined && <div><span className="font-medium">How: </span>{s.fix}</div>}
            </div>
          </li>
        ))}
      </ol>
      <p className="text-muted-foreground text-sm">Before starting Cordon, the same checks run from the command line: <code>docker compose run --rm check</code>. <Button variant="link" className="h-auto p-0" onClick={() => onGo('integrations')}>See each integration</Button></p>
    </>
  );
}

const surfaceName = (s: string) => ({ mcp: 'Claude and other MCP hosts', embed: "The company's own app (SDK)", console: 'Cordon console', admin: 'Admin console', api: 'API' } as Record<string, string>)[s] ?? s;

function ApprovalsPage({ token }: { token: () => Promise<string> }) {
  const [list, setList] = useState<Approval[]>();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const load = useCallback(async () => setList((await api.approvals(await token())).approvals ?? []), [token]);
  useEffect(() => { void load(); }, [load]);
  const decide = async (id: string, verdict: 'approve' | 'reject') => {
    const r = await api.decide(await token(), id, verdict);
    setMessage({ ok: r.outcome === 'executed', text: r.reason });
    await load();
  };
  const pending = (list ?? []).filter((a) => a.status === 'pending');
  const done = (list ?? []).filter((a) => a.status !== 'pending');
  return (
    <>
      <PageHeader title="Approvals" description="Actions over a limit wait here for someone with the right role. Nobody can approve a request they made." />
      {message !== undefined && <p className={message.ok ? 'text-allow text-sm' : 'text-deny text-sm'} data-testid="pov-approval-result">{message.text}</p>}
      <Card>
        <CardHeader><CardTitle>Waiting</CardTitle></CardHeader>
        <CardContent className="grid gap-2">
          {list === undefined && <p className="text-muted-foreground text-sm">Loading…</p>}
          {list !== undefined && pending.length === 0 && <p className="text-muted-foreground text-sm">Nothing is waiting for you.</p>}
          {pending.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm" data-testid="pov-approval">
              <div className="min-w-0">
                <div className="font-medium">{a.label} ${String(a.input.amount)} on {a.recordId}</div>
                <div className="text-muted-foreground text-xs">Asked by {a.requestedBy.userId}. {a.reason}</div>
              </div>
              {a.canDecide
                ? <div className="flex gap-2"><Button size="sm" onClick={() => void decide(a.id, 'approve')} data-testid="pov-approve">Approve</Button><Button size="sm" variant="outline" onClick={() => void decide(a.id, 'reject')}>Reject</Button></div>
                : <Badge variant="approval">needs another approver</Badge>}
            </div>
          ))}
        </CardContent>
      </Card>
      {done.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Decided</CardTitle></CardHeader>
          <CardContent className="grid gap-1 text-sm">
            {done.map((a) => <div key={a.id} className="flex items-center justify-between gap-3"><span className="truncate">{a.label} ${String(a.input.amount)} on {a.recordId}, asked by {a.requestedBy.userId}</span><Badge variant={a.status === 'executed' ? 'allow' : a.status === 'rejected' ? 'deny' : 'mono'}>{a.status}</Badge></div>)}
          </CardContent>
        </Card>
      )}
    </>
  );
}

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
      {p.error !== undefined && <p className="text-deny text-sm">{p.error}</p>}
      {v?.widgets.map((w) => (
        <Card key={w.id} className="min-w-0" data-testid={`pov-access-${w.id}`}>
          <CardHeader><CardTitle>{w.title}</CardTitle></CardHeader>
          <CardContent className="grid gap-5">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-muted-foreground text-left">
                  <tr><th className="py-2 pr-3 font-normal">Field</th>{v.roles.map((r) => <th key={r} className="px-3 py-2 font-normal">{roleName(r)}</th>)}<th className="px-3 py-2 font-normal">Any other role</th><th className="px-3 py-2 font-normal">AI model</th></tr>
                </thead>
                <tbody>
                  {w.fields.map((f) => (
                    <tr key={f.key} className="border-t">
                      <td className="py-2 pr-3">{f.label}</td>
                      {v.roles.map((r) => {
                        const seen = f.roles === undefined || f.roles.includes(r);
                        return <td key={r} className="px-3 py-2"><Treatment seen={seen} otherwise={f.otherwise} /></td>;
                      })}
                      <td className="px-3 py-2"><Treatment seen={f.roles === undefined} otherwise={f.otherwise} /></td>
                      <td className="px-3 py-2">{f.toModel ? <Badge variant="mono">sent</Badge> : <span className="text-muted-foreground">not sent</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {w.actions.length > 0 && (
              <div className="grid gap-3">
                {w.actions.map((a) => (
                  <div key={a.id} className="grid gap-1 rounded-md border p-3 text-sm">
                    <div className="font-medium">{a.label}</div>
                    <div className="text-muted-foreground">
                      Offered to {a.requires.roles === undefined ? 'everyone who sees the screen' : a.requires.roles.map(roleName).join(', ')}
                      {a.requires.permission === undefined ? '' : `, with the ${a.requires.permission} permission`}
                      {a.requires.flag === undefined ? '' : `, while the ${a.requires.flag} flag is on`}.
                    </div>
                    <ol className="grid gap-1">
                      {a.rules.map((r) => <li key={r.id}><span className="font-medium">{decisionWords[r.decision] ?? r.decision}:</span> {r.reason}{r.approvers === undefined ? '' : ` Approved by ${r.approvers.map(roleName).join(', ')}.`}</li>)}
                      <li className="text-muted-foreground">Otherwise it {decisionWords[a.otherwise] ?? a.otherwise}.</li>
                    </ol>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </>
  );
}

function IntegrationsPage({ token }: { token: () => Promise<string> }) {
  const h = useRead(token, 'health', (t) => adminApi.health(t));
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Cordon keeps no users or flags of its own. It reads them live from what the company already runs. Each part is checked now."
        action={<Button variant="outline" size="sm" onClick={() => void h.load()} data-testid="pov-health-refresh"><RefreshCw /> Check again</Button>}
      />
      {h.error !== undefined && <p className="text-deny text-sm">{h.error}</p>}
      <div className="grid gap-3 md:grid-cols-2" data-testid="pov-health">
        {h.value?.components.map((c) => (
          <Card key={c.id} data-testid={`pov-health-${c.id}`}>
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div className="grid gap-1"><CardTitle>{c.name}</CardTitle><CardDescription>{c.kind}</CardDescription></div>
              <Badge variant={c.status === 'ok' ? 'allow' : c.status === 'warn' ? 'approval' : 'deny'}>{c.status === 'ok' ? 'answering' : c.status === 'warn' ? 'needs attention' : 'not answering'}</Badge>
            </CardHeader>
            <CardContent className="text-muted-foreground text-sm">{c.detail}</CardContent>
          </Card>
        ))}
      </div>
      {h.value !== undefined && <p className="text-muted-foreground text-xs">Checked {at(h.value.checkedAt)}.</p>}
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
        action={<div className="flex gap-2 print:hidden"><Button size="sm" variant="outline" onClick={download} data-testid="pov-report-json"><Download /> Download data</Button><Button size="sm" onClick={() => window.print()}><Printer /> Print or save as PDF</Button></div>}
      />
      <article className="grid gap-6 rounded-lg border p-6" data-testid="pov-report">
        <header className="grid gap-1">
          <h2 className="text-xl font-semibold">Cordon pilot at {tenantName(tenant)}</h2>
          <p className="text-muted-foreground text-sm">{v?.from === undefined ? 'No activity recorded yet.' : `${day(v.from)} to ${day(v.to)}`}</p>
        </header>
        <section className="grid gap-2">
          <h3 className="font-medium">Result</h3>
          <p className="text-sm" data-testid="pov-report-result">{met} of {list.length} success criteria met.</p>
          <ul className="grid gap-2">
            {list.map((c) => <li key={c.id} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 text-sm"><span className="pt-0.5"><Criterion met={c.met} /></span><span>{c.label}. <span className="text-muted-foreground">{c.detail}</span></span></li>)}
          </ul>
        </section>
        {v !== undefined && (
          <section className="grid gap-2">
            <h3 className="font-medium">In numbers</h3>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-3">
              <div><dt className="text-muted-foreground">Screens served</dt><dd className="tabular-nums">{v.totals.screens}</dd></div>
              <div><dt className="text-muted-foreground">Actions run</dt><dd className="tabular-nums">{v.totals.actionsRun}</dd></div>
              <div><dt className="text-muted-foreground">Actions stopped</dt><dd className="tabular-nums">{v.totals.blocked}</dd></div>
              <div><dt className="text-muted-foreground">Sent for approval</dt><dd className="tabular-nums">{v.totals.approvalsRequested}</dd></div>
              <div><dt className="text-muted-foreground">People covered</dt><dd className="tabular-nums">{v.totals.people}</dd></div>
              <div><dt className="text-muted-foreground">Cordon time per screen (p95)</dt><dd className="tabular-nums">{v.latency === undefined ? 'not measured' : `${v.latency.p95.toFixed(1)} ms`}</dd></div>
            </dl>
          </section>
        )}
        {h.value !== undefined && (
          <section className="grid gap-2">
            <h3 className="font-medium">Connected to</h3>
            <ul className="grid gap-1 text-sm">{h.value.components.map((c) => <li key={c.id}>{c.name}: {c.kind} <span className="text-muted-foreground">({c.status === 'down' ? 'not answering' : 'answering'})</span></li>)}</ul>
          </section>
        )}
        {v !== undefined && (
          <section className="grid gap-1 text-sm">
            <h3 className="font-medium">How to check these numbers</h3>
            <p className="text-muted-foreground">Each entry in the activity log carries the hash of the one before it, so a changed or deleted entry shows up when the chain is verified. The log for {tenantName(tenant)} has {v.verify.count} entries{v.verify.ok ? ' and verifies.' : `, and breaks at entry ${String(v.verify.brokenAt)}.`}</p>
          </section>
        )}
      </article>
    </>
  );
}

function AuditLog({ tenant, token }: { tenant: string; token: () => Promise<string> }) {
  const [page, setPage] = useState<AuditPage>();
  const [older, setOlder] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<OpenedSnapshot>();

  const load = useCallback(async () => {
    const r = await adminApi.audit(await token(), tenant);
    setOlder([]);
    if (r.ok) { setPage(r.value); setError(undefined); } else setError(r.error);
  }, [token, tenant]);
  useEffect(() => { void load(); }, [load]);

  const more = async () => {
    const before = older.at(-1)?.seq ?? page?.nextBefore;
    if (before === undefined) return;
    const r = await adminApi.audit(await token(), tenant, before);
    if (r.ok) setOlder((o) => [...o, ...r.value.entries.filter((e) => e.seq < before)]);
  };
  const open = async (e: AuditEntry) => {
    const r = await adminApi.snapshot(await token(), tenant, e.seq);
    if (r.ok) { setOpened(r.value); void load(); } else setError(r.error);
  };

  const entries = [...(page?.entries ?? []), ...older];
  const lastSeq = entries.at(-1)?.seq ?? 0;
  const v = page?.verify;
  return (
    <Card className="min-w-0">
      <CardContent className="grid gap-3 pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()} data-testid="admin-refresh"><RefreshCw /> Refresh</Button>
          {v !== undefined && (v.ok
            ? <Badge variant="allow" data-testid="admin-chain"><ShieldCheck /> chain verified · {v.count} entries</Badge>
            : <Badge variant="deny" data-testid="admin-chain"><ShieldAlert /> chain broken at #{v.brokenAt}</Badge>)}
        </div>
        {error !== undefined && <p className="text-deny text-sm" data-testid="admin-audit-error">{error}</p>}
        {entries.length === 0 && error === undefined && <p className="text-muted-foreground text-sm">Nothing recorded yet.</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-xs" data-testid="admin-audit">
            <thead className="text-muted-foreground text-left">
              <tr><th className="p-2">#</th><th className="p-2">When</th><th className="p-2">Who</th><th className="p-2">What</th><th className="p-2">Outcome</th><th className="p-2">Rule</th><th className="p-2" /></tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.seq} className="border-t align-top" data-testid={`admin-entry-${String(e.seq)}`}>
                  <td className="p-2 font-mono">{e.seq}</td>
                  <td className="p-2 whitespace-nowrap">{at(e.at)}</td>
                  <td className="p-2">{e.actor.userId}<div className="text-muted-foreground">{e.actor.roles.join(', ')} · {e.surface}</div></td>
                  <td className="p-2">{e.kind}{e.widget === '' ? '' : ` · ${e.widget}`}{e.action === undefined ? '' : ` · ${e.action}`}</td>
                  <td className="p-2"><Badge variant={outcomeVariant(e.outcome)}>{outcomeLabel[e.outcome] ?? e.outcome}</Badge></td>
                  <td className="p-2"><code className="break-all">{e.rule}</code>{e.reason !== undefined && <div className="text-muted-foreground">{e.reason}</div>}</td>
                  <td className="p-2">
                    {e.snapshot !== undefined && e.kind === 'render' && (
                      <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => void open(e)} data-testid={`admin-open-${String(e.seq)}`}>What they saw</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page?.nextBefore !== undefined && lastSeq > 1 && <Button size="sm" variant="outline" className="justify-self-start" onClick={() => void more()}>Show older entries</Button>}
      </CardContent>
      <Dialog open={opened !== undefined} onOpenChange={(o) => { if (!o) setOpened(undefined); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>What {opened?.entry.actor.userId} saw · #{opened?.entry.seq}</DialogTitle>
            <DialogDescription>
              {opened?.purged === true
                ? 'This payload was deleted under the retention policy. The entry and its hash are still in the log.'
                : 'The exact redacted payload the person was shown. Its hash matches the log entry. This viewing is now in the log.'}
            </DialogDescription>
          </DialogHeader>
          {opened !== undefined && !opened.purged && <pre className="bg-muted max-h-[60vh] overflow-auto rounded-md p-3 text-xs" data-testid="admin-snapshot">{JSON.stringify(opened.payload, null, 2)}</pre>}
        </DialogContent>
      </Dialog>
    </Card>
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
          <textarea className="bg-background min-h-[360px] rounded-md border p-2 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} readOnly={!me.can.propose} aria-label="Manifest YAML" data-testid="admin-manifest-text" />
          {me.can.propose && (
            <div className="flex flex-wrap items-center gap-2">
              <input className="bg-background min-w-0 flex-1 rounded-md border px-2 py-1 text-sm" placeholder="Why this change (shown to the approver)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} aria-label="Reason" />
              <Button size="sm" onClick={() => void propose()} data-testid="admin-propose">Propose change</Button>
            </div>
          )}
          {message !== undefined && <p className={message.ok ? 'text-allow text-sm' : 'text-deny text-sm'} data-testid="admin-manifest-result">{message.text}</p>}
        </CardContent>
      </Card>
      <div className="grid content-start gap-4">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><GitPullRequestArrow className="size-4" /> Waiting for review</CardTitle></CardHeader>
          <CardContent className="grid gap-3 text-xs">
            {pending.length === 0 && <p className="text-muted-foreground">No change is waiting for review.</p>}
            {pending.map((p) => {
              const mine = p.proposedBy === me.userId;
              return (
                <div key={p.id} className="grid gap-2 rounded-md border p-3" data-testid="admin-proposal">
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
                </div>
              );
            })}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><History className="size-4" /> Versions</CardTitle></CardHeader>
          <CardContent className="grid gap-2 text-xs">
            {(gov?.versions ?? []).map((v) => (
              <div key={`${v.hash}-${v.at}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
                <span><code>{v.hash.slice(0, 12)}</code> · {v.via} by {v.by} {at(v.at)}</span>
                {v.hash === gov?.current
                  ? <Badge variant="allow">in force</Badge>
                  : me.can.approve && <Button size="sm" variant="outline" onClick={() => void run((t) => api.rollback(t, v.hash), 'Restored that version.')}>Restore</Button>}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

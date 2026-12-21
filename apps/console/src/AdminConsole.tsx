// The admin console a company runs: its admins sign in with the company's IdP and read the "what they
// saw" log of their own tenant (or every tenant, with the all-tenants permission), check the chain, open
// what a person was shown (which is itself logged), and propose, approve and roll back manifest changes.
// Everything goes through the proxy's /v1/admin routes with the admin's own token; nothing here is demo-only.
import { useCallback, useEffect, useState } from 'react';
import { FileText, GitPullRequestArrow, History, LogOut, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from '@facet/ui';
import { adminApi, api, type AdminMe, type AuditEntry, type AuditPage, type Governance, type OpenedSnapshot } from './api';
import { outcomeLabel, outcomeVariant } from './outcomes';

const MANIFEST_LOG = '_cordon';
const tenantName = (t: string) => (t === MANIFEST_LOG ? 'Manifest changes' : t);
const at = (iso: string) => (iso === '' ? 'at start-up' : new Date(iso).toLocaleString());

export function AdminConsole({ token, signedInAs, onSignOut }: {
  /** The admin's current token: from the IdP, or a demo token in the harness. */
  token: () => Promise<string>;
  signedInAs?: string;
  onSignOut?: () => void;
}) {
  const [me, setMe] = useState<AdminMe>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setMe(undefined);
    setError(undefined);
    void (async () => {
      const r = await adminApi.me(await token());
      if (r.ok) setMe(r.value);
      else setError(r.status === 401 ? 'Your sign-in has expired. Sign in again.' : r.error);
    })();
  }, [token]);

  if (error !== undefined) {
    return (
      <Card data-testid="admin-error">
        <CardHeader><CardTitle>Cordon admin</CardTitle><CardDescription>{error}</CardDescription></CardHeader>
        {onSignOut !== undefined && <CardContent><Button variant="outline" onClick={onSignOut}><LogOut /> Sign out</Button></CardContent>}
      </Card>
    );
  }
  if (me === undefined) return <p className="text-muted-foreground text-sm">Checking your access…</p>;
  const manifestRights = me.can.propose || me.can.approve;
  return (
    <div className="grid gap-4" data-testid="admin-console">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="admin-who">Signed in as <span className="font-medium">{signedInAs ?? me.userId}</span></span>
          <Badge variant="mono">{me.tenantId}</Badge>
          {me.can.readAllTenants && <Badge variant="outline">all tenants</Badge>}
          {me.can.approve && <Badge variant="outline">approves manifest changes</Badge>}
        </div>
        {onSignOut !== undefined && <Button size="sm" variant="outline" onClick={onSignOut} data-testid="sign-out"><LogOut /> Sign out</Button>}
      </div>
      <Tabs defaultValue={me.can.readAudit ? 'audit' : 'manifest'}>
        <TabsList>
          {me.can.readAudit && <TabsTrigger value="audit">Audit log</TabsTrigger>}
          {manifestRights && <TabsTrigger value="manifest">Manifest</TabsTrigger>}
        </TabsList>
        {me.can.readAudit && <TabsContent value="audit"><AuditLog me={me} token={token} /></TabsContent>}
        {manifestRights && <TabsContent value="manifest"><ManifestAdmin me={me} token={token} /></TabsContent>}
      </Tabs>
    </div>
  );
}

function AuditLog({ me, token }: { me: AdminMe; token: () => Promise<string> }) {
  const [tenant, setTenant] = useState(me.tenants[0] ?? me.tenantId);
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
      <CardHeader>
        <CardTitle>What they saw</CardTitle>
        <CardDescription>Every render, action, approval and manifest change, newest first. Opening what a person saw is recorded in the same log.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {me.tenants.length > 1 && (
            <select className="bg-background rounded-md border px-2 py-1 text-sm" aria-label="Tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} data-testid="admin-tenant">
              {me.tenants.map((t) => <option key={t} value={t}>{tenantName(t)}</option>)}
            </select>
          )}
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

// Manifest change requests, as the two operators who run Cordon see them: what is proposed and why,
// approve (never your own) or reject, and the versions that were in force, each one restorable.
import { useCallback, useEffect, useState } from 'react';
import { GitPullRequestArrow, History } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Item } from '@facet/ui';
import { EmptyState, ResultMessage } from './components/feedback';
import { api, type Governance } from './api';

const fmt = (v: unknown) => (v === undefined ? '∅' : JSON.stringify(v));
const when = (iso: string) => (iso === '' ? 'at start-up' : new Date(iso).toLocaleTimeString());

export function ChangeRequests({ operators, version, onApplied }: {
  operators: readonly { id: string; name: string }[];
  /** Changes when a proposal was made, so the list is read again. */
  version: number;
  onApplied: () => void;
}) {
  const [gov, setGov] = useState<Governance>();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const first = operators[0];
  const refresh = useCallback(async () => {
    if (first === undefined) return;
    setGov(await api.governance(await api.token(first.id)));
  }, [first]);
  useEffect(() => { void refresh(); }, [refresh, version]);

  const nameOf = (id: string) => operators.find((o) => o.id === id)?.name.split(' ')[0] ?? id;
  const run = async (as: string, step: (token: string) => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    const r = await step(await api.token(as));
    setMessage(r.ok ? { ok: true, text: done } : { ok: false, text: `${nameOf(as)}: ${r.error}` });
    await refresh();
    if (r.ok) onApplied();
  };

  const pending = gov?.proposals.filter((p) => p.status === 'pending') ?? [];
  const decided = gov?.proposals.filter((p) => p.status !== 'pending').slice(0, 5) ?? [];
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="change-requests">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><GitPullRequestArrow className="size-4" /> Change requests</CardTitle>
          <CardDescription>A change applies only when a second admin approves it. Nobody approves their own.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-xs">
          {message !== undefined && <ResultMessage ok={message.ok} className="text-xs" data-testid="governance-result">{message.text}</ResultMessage>}
          {pending.length === 0 && <EmptyState className="text-xs">No change is waiting for review.</EmptyState>}
          {pending.map((p, i) => (
            <Item key={p.id} variant="outline" size="sm" className="grid gap-2 text-xs" data-testid={`proposal-${String(i)}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="approval">waiting for review</Badge>
                <span>Proposed by {nameOf(p.proposedBy)} at {when(p.proposedAt)}</span>
              </div>
              {p.note !== '' && <p className="italic">“{p.note}”</p>}
              <ul className="grid gap-1">
                {p.changes.map((c) => <li key={c.path} className="break-all"><code>{c.path}</code> <span className="text-muted-foreground">{c.change === 'changed' ? `${fmt(c.from)} → ${fmt(c.to)}` : c.change}</span></li>)}
              </ul>
              <div className="flex flex-wrap gap-2">
                {operators.map((o) => (
                  <Button key={o.id} size="sm" variant={o.id === p.proposedBy ? 'outline' : 'default'} data-testid={`approve-as-${o.id.split('@')[0] ?? ''}`}
                    onClick={() => void run(o.id, (t) => api.decideProposal(t, p.id, 'approve'), `Approved by ${nameOf(o.id)}. The next render and action use it, and each tenant's audit log records the change.`)}>
                    Approve as {nameOf(o.id)}
                  </Button>
                ))}
                <Button size="sm" variant="ghost" data-testid="reject" onClick={() => void run(operators.find((o) => o.id !== p.proposedBy)?.id ?? p.proposedBy, (t) => api.decideProposal(t, p.id, 'reject'), 'Rejected. Nothing changed.')}>Reject</Button>
              </div>
            </Item>
          ))}
          {decided.map((p) => (
            <div key={p.id} className="text-muted-foreground flex flex-wrap items-center gap-2">
              <Badge variant={p.status === 'applied' ? 'allow' : 'deny'}>{p.status}</Badge>
              {p.changes.length} change{p.changes.length === 1 ? '' : 's'} by {nameOf(p.proposedBy)}, {p.status === 'applied' ? 'approved' : 'rejected'} by {nameOf(p.decidedBy ?? '')}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><History className="size-4" /> Versions</CardTitle>
          <CardDescription>Going back to a version that was in force takes one admin. It is logged like any change.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-xs" data-testid="versions">
          {gov?.versions.map((v, i) => (
            <div key={`${v.hash}-${String(i)}`} className="flex flex-wrap items-center gap-2">
              <code>{v.hash.slice(0, 12)}</code>
              <span className="text-muted-foreground">{v.via === 'initial' ? 'from the config file' : v.via === 'approved' ? `approved by ${nameOf(v.by)}` : `restored by ${nameOf(v.by)}`}, {when(v.at)}</span>
              {i === 0
                ? <Badge variant="allow">in force</Badge>
                : v.hash !== gov.current && first !== undefined && (
                  <Button size="sm" variant="outline" className="h-6 text-xs" data-testid={`restore-${String(i)}`}
                    onClick={() => void run(operators[operators.length - 1]?.id ?? first.id, (t) => api.rollback(t, v.hash), `Version ${v.hash.slice(0, 12)} restored by ${nameOf(operators[operators.length - 1]?.id ?? first.id)}.`)}>
                    Restore
                  </Button>
                )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

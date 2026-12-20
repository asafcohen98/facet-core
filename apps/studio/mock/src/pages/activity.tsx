import * as React from 'react';
import { toast } from 'sonner';
import { Check, Eye, Hand, Link2, Search, ShieldCheck, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AUDIT, AUDIT_TOTAL } from '@/data';
import { cn } from '@/lib/utils';
import { useStore } from '@/store';
import { PageHead } from './overview';

const ICON = { allow: Check, deny: X, mask: Eye, approval: Hand };
const TONE = { allow: 'text-success', deny: 'text-destructive', mask: 'text-sky-600', approval: 'text-amber-600' };
const WORD = { allow: 'Allowed', deny: 'Denied', mask: 'Shown with limits', approval: 'Waiting for approval' };
const hash = (str: string) => { let h = 2166136261; for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); };

export function ActivityPage() {
  const { s, set } = useStore();
  const [filter, setFilter] = React.useState('all');
  const [q, setQ] = React.useState('');
  const [progress, setProgress] = React.useState<number | null>(null);
  const total = AUDIT_TOTAL + s.audit.length - AUDIT.length;
  const list = s.audit.filter((e) => (filter === 'all' || e.kind === filter) && (!q || `${e.who} ${e.what} ${e.rule}`.toLowerCase().includes(q.toLowerCase())));
  const verify = () => {
    setProgress(0);
    let p = 0;
    const id = setInterval(() => {
      p += 7; setProgress(Math.min(p, 100));
      if (p >= 100) { clearInterval(id); setProgress(null); set((x) => ({ ...x, verified: true, audit: x.audit.map((e) => ({ ...e, fresh: false })) })); toast.success('Chain intact', { description: `${total.toLocaleString('en-US')} entries checked.` }); }
    }, 45);
  };
  return (
    <>
      <PageHead title="Activity" sub="Every render, action and Studio change, in plain language, with the rule that decided it. Each entry is chained to the one before it, so nobody can edit the past unnoticed.">
        <Tabs value={filter} onValueChange={setFilter}><TabsList><TabsTrigger value="all">Everything</TabsTrigger><TabsTrigger value="action">Actions</TabsTrigger><TabsTrigger value="render">Renders</TabsTrigger><TabsTrigger value="studio">Studio</TabsTrigger></TabsList></Tabs>
      </PageHead>
      <Card className="mb-4 flex-row flex-wrap items-center gap-4 px-5 py-4">
        <span className={cn('grid size-10 place-items-center rounded-lg', s.verified ? 'bg-primary text-primary-foreground' : 'bg-muted')}>{s.verified ? <ShieldCheck className="size-5" /> : <Link2 className="size-5" />}</span>
        <div className="min-w-60 flex-1">
          <div className="font-medium">{progress !== null ? 'Checking the chain…' : s.verified ? 'Chain intact' : 'Tamper-evident log'}</div>
          <div className="text-muted-foreground text-sm">{s.verified ? `${total.toLocaleString('en-US')} entries checked for Acme Bank and Borealis Credit Union. Head ${hash(String(total))}.` : `${total.toLocaleString('en-US')} entries. Exportable to a SIEM.`}</div>
          {progress !== null ? <Progress value={progress} className="mt-2 max-w-80" /> : null}
        </div>
        {s.verified ? <Button variant="outline" onClick={() => toast('Export goes to syslog or OpenTelemetry. It is set up in M7b.')}>Export to SIEM</Button> : <Button onClick={verify} disabled={progress !== null}><ShieldCheck />Verify chain</Button>}
      </Card>
      <div className="relative mb-3 max-w-md"><Search className="text-muted-foreground absolute top-2.5 left-3 size-4" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people, hosts, rules" className="pl-9" aria-label="Search activity" /></div>
      <Card className="gap-0 py-0">
        {list.length ? list.map((e, i) => {
          const I = ICON[e.decision];
          return (
            <div key={`${e.t}${e.what}${i}`} className={cn('grid grid-cols-[32px_minmax(0,1fr)] items-center gap-3 border-t px-4 py-3 first:border-t-0 sm:grid-cols-[56px_32px_minmax(0,1fr)_auto]', e.fresh && 'bg-primary/5')}>
              <time className="text-muted-foreground text-xs max-sm:hidden">{e.t}</time>
              <span className={cn('grid size-8 place-items-center rounded-md border', TONE[e.decision])}><I className="size-4" /></span>
              <div className="min-w-0 text-sm"><b className="font-medium">{e.who}</b> <span className="text-muted-foreground">({e.detail})</span> {e.what}<div className="text-muted-foreground text-xs">{WORD[e.decision]} by <code className="font-mono">{e.rule}</code><span className="sm:hidden">, {e.t}</span></div></div>
              <code className="text-muted-foreground font-mono text-[11px] max-sm:hidden">{hash(e.what + e.t)}</code>
            </div>
          );
        }) : <div className="text-muted-foreground p-10 text-center text-sm">Nothing matches. Try another word or show everything.</div>}
      </Card>
    </>
  );
}

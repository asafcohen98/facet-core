import { toast } from 'sonner';
import { CheckCircle2, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/misc';
import { AlertCard, CarbonButton, RiskCardView } from '@/components/renders';
import { REVIEW, SEED, type ReviewItem } from '@/data';
import { cn } from '@/lib/utils';
import { useStore } from '@/store';
import { PageHead } from './overview';

function Stage({ item, choice }: { item: ReviewItem; choice: string }) {
  const acme = SEED['acme-bank'];
  if (item.id === 'ack') {
    const a = acme.alerts.find((x) => x.title.startsWith('Kerberoasting')) ?? acme.alerts[0];
    return <AlertCard a={a} button={choice === 'Leave the button off' ? null : <span className="rounded-sm outline-2 outline-offset-2 outline-amber-500 outline-dashed"><CarbonButton tone="secondary">Acknowledge</CarbonButton></span>} />;
  }
  if (item.id === 'caption') {
    const h = acme.hosts[0];
    return <RiskCardView host={h} caption={{ OS: h.os, Owner: h.owner, IP: h.ip, 'Leave empty': '' }[choice] ?? ''} highlight />;
  }
  return <AlertCard a={{ severity: 'informational', title: 'Agent heartbeat delayed', description: 'The Halvard agent missed 3 consecutive heartbeats.', hostname: 'acme-ws-0286', technique: 'T1562.001', created_at: '2026-12-21T08:46:18Z' }} highlight="severity" />;
}

export function Review() {
  const { s, set } = useStore();
  const left = REVIEW.filter((r) => !s.decided[r.id]).length;
  return (
    <>
      <PageHead title={left ? `${left} things need you` : 'Nothing needs you'}
        sub={left ? 'Facet bound 20 of 22 fields on its own. These are the two it is unsure about, and one API change that needs a decision. Each is shown on the real component.' : 'Every binding is confirmed. Facet asks again only when a contract change needs a person.'} />
      {!left ? (
        <Card className="items-center py-12 text-center">
          <CheckCircle2 className="text-primary-strong size-10" />
          <div><div className="font-semibold">All clear</div><p className="text-muted-foreground text-sm">Next, decide who can use each element.</p></div>
          <Button asChild><a href="#access">Open Access</a></Button>
        </Card>
      ) : null}
      <div className="grid gap-4">
        {REVIEW.map((r) => {
          const choice = s.choice[r.id];
          const done = s.decided[r.id];
          return (
            <Card key={r.id} className={cn('grid gap-0 overflow-hidden py-0 md:grid-cols-2', done && 'opacity-90')}>
              <div className="bg-muted/50 grid min-h-56 place-items-center border-b bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:16px_16px] p-6 md:border-r md:border-b-0">
                <div className="w-full max-w-sm"><Stage item={r} choice={choice} /></div>
              </div>
              <div className="flex flex-col gap-3 p-6">
                <div className="flex flex-wrap gap-2">
                  <Badge variant={r.kind === 'change' ? 'aqua' : 'warning'}>{r.kind === 'change' ? 'API change' : 'Unsure binding'}</Badge>
                  <Badge variant="outline">{r.element === 'alerts' ? 'Alert feed' : 'Risk card'}</Badge>
                </div>
                <h3 className="text-base font-semibold">{r.title}</h3>
                {r.conf ? <div className="text-muted-foreground flex items-center gap-3 text-sm"><span className="whitespace-nowrap">Facet is {Math.round(r.conf * 100)}% sure</span><Progress value={r.conf * 100} className="max-w-40 bg-amber-500/15 [&>div]:bg-amber-500" /></div> : null}
                <p className="text-muted-foreground text-sm">{r.why}</p>
                {done ? (
                  <div className="bg-primary/10 text-foreground flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium">
                    <CheckCircle2 className="text-primary-strong size-4" />{done}<span className="flex-1" />
                    <Button variant="ghost" size="sm" onClick={() => set((x) => ({ ...x, decided: Object.fromEntries(Object.entries(x.decided).filter(([k]) => k !== r.id)) }))}><Undo2 />Undo</Button>
                  </div>
                ) : (
                  <>
                    <div role="radiogroup" aria-label={r.title} className="grid gap-2">
                      {r.options.map((o, i) => (
                        <button key={o} type="button" role="radio" aria-checked={choice === o} onClick={() => set((x) => { x.choice[r.id] = o; return x; })}
                          className={cn('flex h-11 items-center gap-3 rounded-md border px-3 text-left text-sm font-medium transition-colors hover:bg-accent', choice === o && 'border-primary ring-primary/30 ring-[3px]')}>
                          <span className={cn('size-4 rounded-full border', choice === o && 'border-primary border-[5px]')} />{o}
                          {i === 0 ? <span className="text-muted-foreground ml-auto text-xs font-normal">Facet’s pick</span> : null}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-3">
                      <Button onClick={() => {
                        set((x) => {
                          x.decided[r.id] = r.kind === 'change' ? (choice.startsWith('Confirm') ? 'Alert feed 1.1.0 published' : 'Alert feed stays on 1.0.0') : `Uses ${choice}`;
                          x.audit.unshift({ t: '09:30', who: 'Lena Ortiz', detail: 'Product manager, Halvard', what: `decided “${r.title}”: ${choice}`, rule: 'studio:review', decision: 'allow', kind: 'studio', fresh: true });
                          return x;
                        });
                        if (left === 1) toast.success('All confirmed', { description: 'Next, decide who can use each element.', action: { label: 'Open Access', onClick: () => { location.hash = 'access'; } } });
                      }}>Confirm</Button>
                      <span className="text-muted-foreground text-xs">Recorded in Activity.</span>
                    </div>
                  </>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}

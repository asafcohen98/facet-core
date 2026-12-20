import { ArrowRight, Boxes, CheckCircle2, Code2, Plug, SlidersHorizontal } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AgentsTable, FindingsTable } from '@/components/renders';
import { REAL, REVIEW, SOURCES } from '@/data';
import { draftChanges, useStore } from '@/store';
import { cn } from '@/lib/utils';

export function PageHead({ title, sub, children }: { title: string; sub: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end gap-4">
      <div className="min-w-0 flex-[1_1_420px]">
        <h1 className="text-[28px] leading-tight font-bold tracking-tight md:text-3xl">{title}</h1>
        <p className="text-muted-foreground mt-1.5 max-w-[68ch] text-[15px]">{sub}</p>
      </div>
      {children}
    </div>
  );
}

export function Overview() {
  const { s } = useStore();
  const left = REVIEW.filter((r) => !s.decided[r.id]).length;
  const steps = [
    { n: 1, icon: Plug, title: 'Connect', text: 'Point Facet at your API spec and, if you have one, your component library.', stat: `${SOURCES.length} APIs connected`, done: true, href: '#sources', cta: 'Sources' },
    { n: 2, icon: Boxes, title: 'Generate', text: 'Facet binds API fields to UI and generates live elements. You confirm only what it is unsure about.', stat: left ? `${left} things need you` : 'All bindings confirmed', done: left === 0, href: left ? '#review' : '#elements', cta: left ? 'Review' : 'Elements' },
    { n: 3, icon: SlidersHorizontal, title: 'Control', text: 'Decide which plans, roles and accounts can see each element and run each action.', stat: draftChanges(s).length ? 'Unpublished changes' : `${s.published ? 'Published today' : '5 capabilities, 2 plans'}`, done: s.published > 0, href: '#access', cta: 'Access' },
    { n: 4, icon: Code2, title: 'Embed', text: 'Customers drop the element into their React app, a plain HTML page or an AI assistant.', stat: '3 surfaces, 0 lines of glue code', done: false, href: '#embed', cta: 'Embed' },
  ];
  return (
    <>
      <PageHead title="Your API, as UI your customers can use anywhere" sub="Facet reads an API and the vendor’s components, generates live UI elements bound to the real business logic, and serves them under the vendor’s rules in customers’ apps and AI assistants." />

      <ol className="grid gap-3 md:grid-cols-4">
        {steps.map((st, i) => (
          <li key={st.n} className="relative">
            <a href={st.href} className="bg-card hover:border-primary group flex h-full flex-col gap-3 rounded-xl border p-5 shadow-sm transition-colors">
              <div className="flex items-center gap-3">
                <span className={cn('grid size-9 place-items-center rounded-lg', st.done ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground')}>
                  {st.done ? <CheckCircle2 className="size-5" /> : <st.icon className="size-5" />}
                </span>
                <span className="text-muted-foreground text-xs font-medium">Step {st.n}</span>
              </div>
              <div>
                <div className="font-semibold">{st.title}</div>
                <p className="text-muted-foreground mt-1 text-sm">{st.text}</p>
              </div>
              <div className="mt-auto flex items-center justify-between border-t pt-3 text-sm">
                <span className="font-medium">{st.stat}</span>
                <span className="text-primary-strong flex items-center gap-1 text-xs font-medium group-hover:underline">{st.cta}<ArrowRight className="size-3.5" /></span>
              </div>
            </a>
            {i < steps.length - 1 ? <ArrowRight className="text-muted-foreground bg-background absolute top-1/2 -right-3 z-10 hidden size-4 -translate-y-1/2 rounded-full md:block" /> : null}
          </li>
        ))}
      </ol>

      <div className="mt-8 mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Running on real open-source products</h2>
          <p className="text-muted-foreground text-sm">Two real APIs, installed locally from their public images and read live. No glue code was written for either.</p>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="gap-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">DefectDojo <Badge variant="aqua">Real API</Badge></CardTitle>
            <CardDescription>Open-source vulnerability management, version 3.6.100. Facet read its 371 operations and generated a findings element for its customers to embed.</CardDescription>
            <CardAction><Button variant="outline" size="sm" asChild><a href="#el-findings">Open</a></Button></CardAction>
          </CardHeader>
          <CardContent><FindingsTable limit={4} /></CardContent>
        </Card>
        <Card className="gap-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">Wazuh <Badge variant="aqua">Real API</Badge></CardTitle>
            <CardDescription>Open-source security platform, server API 5.0.0. Facet read its 100 operations and generated an agents element; its rate limit of 300 a minute is enforced.</CardDescription>
            <CardAction><Button variant="outline" size="sm" asChild><a href="#el-agents">Open</a></Button></CardAction>
          </CardHeader>
          <CardContent><AgentsTable limit={4} /></CardContent>
        </Card>
      </div>

      <div className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-4">
        {[
          ['0', 'lines of glue code written'],
          ['91%', 'of bindings made without a person (20 of 22)'],
          [`${REAL.defectdojo.count + REAL.wazuh.total}`, 'real records rendered from DefectDojo and Wazuh'],
          ['3', 'surfaces from one element'],
        ].map(([n, l]) => (
          <div key={l} className="bg-card p-5">
            <div className="text-3xl font-bold tracking-tight">{n}</div>
            <div className="text-muted-foreground mt-1 text-sm">{l}</div>
          </div>
        ))}
      </div>
    </>
  );
}

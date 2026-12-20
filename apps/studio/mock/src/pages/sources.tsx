import * as React from 'react';
import { Check, Loader2, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { CONNECT_STEPS, SOURCES } from '@/data';
import { cn } from '@/lib/utils';
import { PageHead } from './overview';

export function Sources() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <PageHead title="Sources" sub="The APIs Facet reads, and the component libraries it renders with. A developer connects each one once. Facet re-reads them every 15 minutes and on webhook, and adapts the elements when a contract changes.">
        <Button onClick={() => setOpen(true)}><Plus />Connect a source</Button>
      </PageHead>
      <div className="grid gap-4">
        {SOURCES.map((src) => (
          <Card key={src.id} className="gap-4">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                {src.name} <span className="text-muted-foreground text-sm font-normal">{src.version}</span>
                {src.real ? <Badge variant="aqua">Real open-source product</Badge> : <Badge variant="secondary">Fictional demo vendor</Badge>}
                <Badge variant="success"><Check />Connected</Badge>
              </CardTitle>
              <CardDescription>{src.what}</CardDescription>
              <CardAction><Button variant="outline" size="sm" asChild><a href="#elements">See elements</a></Button></CardAction>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ['API spec', `${src.spec}, ${src.operations} operations`],
                  ['Components', src.components],
                  ['Elements generated', src.elements.join(', ')],
                  ['Data in the demo', src.data],
                  ['Rate limit Facet keeps to', src.limit],
                  ['Spec address', src.url],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-muted-foreground text-xs">{k}</dt>
                    <dd className={cn('mt-0.5', k === 'Spec address' && 'font-mono text-xs break-all')}>{v}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        ))}
      </div>
      <ConnectDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function ConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [step, setStep] = React.useState(-1);
  React.useEffect(() => { if (!open) setStep(-1); }, [open]);
  React.useEffect(() => {
    if (step < 0 || step >= CONNECT_STEPS.length) return;
    const t = setTimeout(() => setStep((x) => x + 1), 550);
    return () => clearTimeout(t);
  }, [step]);
  const done = step >= CONNECT_STEPS.length;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Connect a source</DialogTitle>
          <DialogDescription>Facet only reads. Nothing reaches customers until you decide who gets what.</DialogDescription>
        </DialogHeader>
        {step < 0 ? (
          <div className="grid gap-4">
            <div className="grid gap-2"><Label htmlFor="spec">API spec (OpenAPI or MCP server)</Label><Input id="spec" defaultValue="http://127.0.0.1:4200/openapi.json" className="font-mono" /></div>
            <div className="grid gap-2"><Label htmlFor="lib">Component library (optional)</Label><Input id="lib" defaultValue="@facet-app/demo-vendor-ui" className="font-mono" /><p className="text-muted-foreground text-xs">An npm package or git ref. Leave it empty to use Facet’s own elements in your colours.</p></div>
            <div className="grid gap-2"><Label htmlFor="key">API credential</Label><Input id="key" defaultValue="Stored in Facet’s key vault" readOnly /><p className="text-muted-foreground text-xs">Encrypted per customer and never sent to a browser.</p></div>
          </div>
        ) : (
          <ol className="grid gap-1" aria-live="polite">
            {CONNECT_STEPS.map((c, i) => (
              <li key={c.label} className={cn('flex items-start gap-3 rounded-md px-1 py-2 transition-opacity', i > step && 'opacity-40')}>
                <span className={cn('mt-0.5 grid size-5 place-items-center rounded-full border', i < step && 'bg-primary border-primary text-primary-foreground')}>
                  {i < step ? <Check className="size-3" /> : i === step ? <Loader2 className="size-3 animate-spin" /> : null}
                </span>
                <span><span className="block text-sm font-medium">{c.label}</span><span className="text-muted-foreground text-sm">{i < step ? c.result : i === step ? 'Working…' : 'Waiting'}</span></span>
              </li>
            ))}
          </ol>
        )}
        <DialogFooter>
          {step < 0 ? <><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button onClick={() => setStep(0)}>Connect</Button></>
            : <Button disabled={!done} asChild={done}>{done ? <a href="#review" onClick={() => onOpenChange(false)}>Review 2 bindings</a> : <span>Reading…</span>}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import * as React from 'react';
import { toast } from 'sonner';
import { ArrowRight, Check, Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LevelBadge } from '@/components/level';
import { ACCOUNTS, CAPABILITIES, COLUMNS, LEVELS, PEOPLE, RULES, USAGE, type Level } from '@/data';
import { cn } from '@/lib/utils';
import { draftChanges, useStore } from '@/store';
import { PageHead } from './overview';

const colName = (id: string) => COLUMNS.find((c) => c.id === id)?.name ?? id;
const capName = (id: string) => CAPABILITIES.find((c) => c.id === id)?.name ?? id;

export function Access() {
  const { s, set } = useStore();
  const [cap, setCap] = React.useState('contain');
  const [impact, setImpact] = React.useState(false);
  const changes = draftChanges(s);
  const setCell = (c: string, col: string, v: Level | null) => set((x) => { x.draft[c][col] = v; return x; });

  return (
    <>
      <PageHead title="Access" sub="Decide which plans, roles and accounts can see each capability and run its actions. The strictest setting wins. Changes stay a draft until you publish them." />
      <Tabs defaultValue="matrix">
        <div className="flex flex-wrap items-center gap-3">
          <TabsList><TabsTrigger value="matrix">By audience</TabsTrigger><TabsTrigger value="plans">Plans</TabsTrigger></TabsList>
          <span className="flex-1" />
          <div className="flex flex-wrap gap-2">{LEVELS.map((l) => <LevelBadge key={l.id} level={l.id} />)}</div>
        </div>
        <TabsContent value="matrix" className="mt-3">
          <Card className="overflow-hidden py-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-separate border-spacing-0 text-sm">
                <thead>
                  <tr className="text-xs">
                    <th className="bg-card sticky left-0 z-10 border-b px-4 py-2" />
                    {(['Plans', 'Roles', 'Accounts'] as const).map((g) => (
                      <th key={g} colSpan={COLUMNS.filter((c) => c.group === g).length} className="text-foreground border-b border-l px-3 py-2 text-left font-semibold">{g}</th>
                    ))}
                  </tr>
                  <tr className="text-muted-foreground text-xs">
                    <th className="bg-card sticky left-0 z-10 border-b px-4 py-2 text-left font-medium">Capability</th>
                    {COLUMNS.map((c, i) => (
                      <th key={c.id} className={cn('border-b px-2 py-2 text-center font-medium whitespace-nowrap', (i === 0 || COLUMNS[i - 1].group !== c.group) && 'border-l')}>
                        {c.name}{c.plan ? <span className="text-muted-foreground/70 block font-normal">{c.plan === 'enterprise' ? 'Enterprise' : 'Standard'}</span> : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {CAPABILITIES.map((c) => (
                    <tr key={c.id} className={cn(cap === c.id && 'bg-muted/40')}>
                      <th scope="row" className={cn('bg-card sticky left-0 z-10 border-b px-4 py-3 text-left font-normal', cap === c.id && 'bg-muted')}>
                        <button type="button" className="text-left" onClick={() => setCap(c.id)}>
                          <span className="block font-medium">{c.name}</span>
                          <span className="text-muted-foreground text-xs">{c.element}</span>
                        </button>
                      </th>
                      {COLUMNS.map((col, i) => {
                        const v = s.draft[c.id][col.id];
                        const shown = (v ?? s.draft[c.id][col.plan ?? 'standard']) as Level;
                        const changed = v !== s.live[c.id][col.id];
                        return (
                          <td key={col.id} className={cn('border-b p-1.5 text-center', (i === 0 || COLUMNS[i - 1].group !== col.group) && 'border-l')}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button type="button" onFocus={() => setCap(c.id)} aria-label={`${c.name}, ${col.name}: ${LEVELS[shown].label}`}
                                  className="hover:bg-accent focus-visible:ring-ring/50 relative inline-flex h-10 w-full min-w-24 items-center justify-center rounded-md outline-none focus-visible:ring-[3px]">
                                  <LevelBadge level={shown} inherited={v == null} short />
                                  {changed ? <span className="bg-primary absolute top-1 right-1 size-2 rounded-full" title="Changed in draft" /> : null}
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent className="w-72" align="center">
                                <DropdownMenuLabel className="text-muted-foreground text-xs font-normal"><span className="text-foreground block text-sm font-medium">{c.name}</span>{col.group.slice(0, -1)}: {col.name}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuRadioGroup value={v == null ? 'inherit' : String(v)} onValueChange={(val) => setCell(c.id, col.id, val === 'inherit' ? null : (Number(val) as Level))}>
                                  {LEVELS.map((l) => (
                                    <DropdownMenuRadioItem key={l.id} value={String(l.id)} disabled={!c.actions.length && l.id >= 2}>
                                      <span><span className="block font-medium">{l.label}</span><span className="text-muted-foreground text-xs">{!c.actions.length && l.id >= 2 ? 'No actions in this capability' : l.id === 3 && c.destructive ? 'Destructive: a security lead approves this' : l.help}</span></span>
                                    </DropdownMenuRadioItem>
                                  ))}
                                  {col.group === 'Accounts' ? (<><DropdownMenuSeparator /><DropdownMenuRadioItem value="inherit"><span><span className="block font-medium">Follow the plan</span><span className="text-muted-foreground text-xs">No exception for this account</span></span></DropdownMenuRadioItem></>) : null}
                                </DropdownMenuRadioGroup>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <div className="mt-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <Card className="gap-3">
              <CardHeader><CardTitle>Rules inside “{capName(cap)}”</CardTitle><CardDescription>Field and row rules, in plain sentences. They compile to the gateway’s policies; nobody edits YAML.</CardDescription></CardHeader>
              <CardContent className="grid">
                {(RULES[cap] ?? []).map((r) => (
                  <div key={r.text} className="flex gap-3 border-t py-3 first:border-t-0">
                    <Check className="text-primary-strong mt-0.5 size-4 shrink-0" />
                    <div><div className="text-sm font-medium">{r.text}</div><div className="text-muted-foreground text-sm">{r.why}</div></div>
                  </div>
                ))}
                <Button variant="outline" size="sm" className="mt-2 w-fit">Add a rule</Button>
              </CardContent>
            </Card>
            <Card className="gap-3">
              <CardHeader><CardTitle>How it resolves</CardTitle><CardDescription>Each person gets the strictest of their plan (or account) and their role.</CardDescription></CardHeader>
              <CardContent className="grid gap-2">
                {PEOPLE.map((p) => {
                  const acc = ACCOUNTS.find((a) => a.id === p.account) ?? ACCOUNTS[0];
                  const accLvl = (s.draft[cap][acc.id] ?? s.draft[cap][acc.plan]) as Level;
                  const eff = Math.min(accLvl, s.draft[cap][p.role] ?? 0) as Level;
                  return (
                    <div key={p.id} className="flex items-center gap-3 text-sm">
                      <span className={cn('grid size-7 place-items-center rounded-full text-xs font-semibold text-white', p.color)}>{p.name[0]}</span>
                      <span className="min-w-0 flex-1"><span className="font-medium">{p.name}</span> <span className="text-muted-foreground text-xs">{colName(p.role)}, {acc.name}</span></span>
                      <LevelBadge level={eff} short />
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
        <TabsContent value="plans" className="mt-3">
          <div className="grid gap-4 md:grid-cols-2">
            {(['standard', 'enterprise'] as const).map((p) => (
              <Card key={p} className={cn(p === 'enterprise' && 'border-primary')}>
                <CardHeader>
                  <CardTitle className="text-xl">{p === 'enterprise' ? 'Enterprise' : 'Standard'}</CardTitle>
                  <CardDescription>{ACCOUNTS.filter((a) => a.plan === p).map((a) => a.name).join(', ')}. This is what sales can promise.</CardDescription>
                </CardHeader>
                <CardContent className="grid">
                  {CAPABILITIES.map((c) => {
                    const v = s.draft[c.id][p] as Level;
                    return (
                      <div key={c.id} className="flex items-center gap-3 border-t py-2.5 text-sm first:border-t-0">
                        <span className={cn('flex-1', v === 0 && 'text-muted-foreground line-through')}>{c.name}</span>
                        <LevelBadge level={v} />
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      {changes.length ? (
        <div className="bg-card fixed inset-x-3 bottom-3 z-30 mx-auto flex max-w-2xl flex-wrap items-center gap-3 rounded-xl border p-3 pl-4 shadow-lg md:left-64">
          <span className="bg-primary size-2 rounded-full" />
          <p className="flex-1 text-sm"><b>{changes.length}</b> unpublished change{changes.length > 1 ? 's' : ''}. Customers still get the live version.</p>
          <Button variant="ghost" size="sm" onClick={() => set((x) => ({ ...x, draft: JSON.parse(JSON.stringify(x.live)) }))}>Discard</Button>
          <Button variant="outline" size="sm" asChild><a href="#embed">Preview</a></Button>
          <Button size="sm" onClick={() => setImpact(true)}>Review and publish</Button>
        </div>
      ) : null}
      <ImpactDialog open={impact} onOpenChange={setImpact} />
    </>
  );
}

function ImpactDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { s, set } = useStore();
  const [note, setNote] = React.useState('Containment from customers’ own tools moves to Enterprise only.');
  const changes = draftChanges(s);
  const blocks = changes.map((ch) => {
    const col = COLUMNS.find((c) => c.id === ch.col) ?? COLUMNS[0];
    const affected = col.group === 'Plans' ? ACCOUNTS.filter((a) => a.plan === col.id && s.draft[ch.cap][a.id] == null) : col.group === 'Accounts' ? ACCOUNTS.filter((a) => a.id === col.id) : ACCOUNTS;
    const u = affected.map((a) => USAGE[ch.cap][a.id]);
    const from = (ch.from ?? s.live[ch.cap][col.plan ?? 'standard']) as Level;
    const to = (ch.to ?? s.draft[ch.cap][col.plan ?? 'standard']) as Level;
    const who = col.group === 'Plans' ? `${col.name} customers` : col.group === 'Roles' ? `${col.name}s` : col.name;
    const sees = to < from
      ? (ch.cap === 'contain' && to < 2 ? `The Isolate and Release buttons disappear for ${who}, in every app and AI assistant. Hosts stay visible.` : to === 0 ? `${who} see “not available” where the element was.` : `${who} lose actions on ${capName(ch.cap)}.`)
      : `${who} gain ${LEVELS[to].label.toLowerCase()} on ${capName(ch.cap)}.`;
    return { ch, col, affected, embeds: u.reduce((n, x) => n + x.embeds, 0), uses: u.reduce((n, x) => n + x.uses, 0), pending: u.reduce((n, x) => n + (x.pending ?? 0), 0), from, to, sees };
  });
  const publish = () => {
    set((x) => {
      for (const b of blocks) {
        x.live[b.ch.cap][b.ch.col] = b.ch.to;
        x.audit.unshift({ t: '09:31', who: 'Lena Ortiz', detail: 'Product manager, Halvard', what: `published ${capName(b.ch.cap)} for ${b.col.name}: ${LEVELS[b.from].label} → ${LEVELS[b.to].label}. “${note}”`, rule: 'studio:access', decision: 'allow', kind: 'studio', fresh: true });
      }
      x.published += 1; x.verified = false;
      return x;
    });
    onOpenChange(false);
    toast.success('Published', { description: 'Customers get it on their next render.', action: { label: 'Preview as Bea', onClick: () => { location.hash = 'embed'; } } });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Before you publish</DialogTitle><DialogDescription>Who this touches and how much they use it today.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          {blocks.map((b) => (
            <div key={`${b.ch.cap}${b.ch.col}`} className="overflow-hidden rounded-lg border">
              <div className="bg-muted/50 flex flex-wrap items-center gap-2 px-4 py-3 text-sm font-medium">
                {capName(b.ch.cap)} for {b.col.name}: <LevelBadge level={b.from} short /><ArrowRight className="text-muted-foreground size-3.5" /><LevelBadge level={b.to} short />
                <span className="flex-1" />{b.to < b.from ? <Badge variant="success">Narrows access</Badge> : <Badge variant="warning">Widens access</Badge>}
              </div>
              <div className="grid grid-cols-2 border-t sm:grid-cols-4">
                {[[b.affected.length, b.affected.map((a) => a.name).join(', ')], [b.embeds, 'active embeds'], [b.uses.toLocaleString('en-US'), 'uses in 30 days'], [b.pending, b.to < 2 && b.from >= 2 ? 'open requests cancelled' : 'open requests']].map(([n, l], i) => (
                  <div key={i} className="border-r p-3 last:border-r-0 max-sm:[&:nth-child(2)]:border-r-0"><div className="text-xl font-bold">{n}</div><div className="text-muted-foreground text-xs">{l}</div></div>
                ))}
              </div>
              <div className="flex gap-2 border-t px-4 py-3 text-sm"><Eye className="text-muted-foreground mt-0.5 size-4 shrink-0" /><span>{b.sees} <a href="#embed" onClick={() => onOpenChange(false)} className="text-primary-strong font-medium underline-offset-4 hover:underline">Preview it</a></span></div>
            </div>
          ))}
          <label className="grid gap-2 text-sm font-medium">Note for the activity log<Textarea value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <p className="text-muted-foreground text-xs">Usage counts are sample numbers in this mock-up; the Studio reads them from gateway telemetry.</p>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Keep editing</Button><Button onClick={publish}>Publish</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import * as React from 'react';
import { toast } from 'sonner';
import { AppWindow, Bot, FileCode2, Info, Lock, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LevelBadge } from '@/components/level';
import { AlertCard, CarbonButton, FindingsTable, HostsTableView, NotAvailable, PeopleTable } from '@/components/renders';
import { ACCOUNTS, CAPABILITIES, LEVELS, PEOPLE, ROLES, SEED, type Exposure, type Level } from '@/data';
import { cn } from '@/lib/utils';
import { draftChanges, effective, useStore } from '@/store';
import { CodeBlock, GALLERY, snippets } from './elements';
import { PageHead } from './overview';

type Surface = 'web' | 'html' | 'ai';
const EL = [
  { id: 'hosts', label: 'Hosts table' }, { id: 'alerts', label: 'Alert feed' }, { id: 'people', label: 'People' }, { id: 'findings', label: 'Findings (DefectDojo)' },
];

function Actions({ lvl, host, who }: { lvl: Level; host: string; who: string }) {
  if (lvl < 2) return null;
  return <CarbonButton tone="danger" pill={lvl === 2 ? 'Needs approval' : undefined} onClick={() => toast(`Preview only`, { description: lvl === 2 ? `For ${who} this asks a SOC lead to approve isolating ${host}.` : `For ${who} this isolates ${host}, through the gateway.` })}>Isolate host</CarbonButton>;
}

function Render({ el, personId, ex, surface }: { el: string; personId: string; ex: Exposure; surface: Surface }) {
  const p = PEOPLE.find((x) => x.id === personId) ?? PEOPLE[0];
  const acc = ACCOUNTS.find((a) => a.id === p.account) ?? ACCOUNTS[0];
  const d = SEED[p.account];
  const L = (c: string) => effective(ex, c, personId);
  if (el === 'findings') return <FindingsTable limit={surface === 'web' ? 6 : 3} compact={surface !== 'web'} />;
  if (el === 'people') {
    if (surface === 'ai') return <NotAvailable title="Not available in AI assistants" why="Halvard keeps personal data about employees out of AI assistants." />;
    if (L('accounts') === 0) return <NotAvailable title="People is not available" why={p.role === 'mssp-partner' ? 'People data stays with the customer’s own staff.' : 'Your plan does not include this view.'} />;
    return <PeopleTable account={p.account} />;
  }
  if (el === 'alerts') {
    if (L('triage') === 0) return <NotAvailable title="Alerts is not available" why="Your plan does not include this view." />;
    return <div className="grid gap-2">{d.alerts.slice(0, surface === 'web' ? 4 : 2).map((a) => <AlertCard key={a.id} a={a} button={L('triage') >= 2 ? <CarbonButton tone="ghost">Resolve</CarbonButton> : null} />)}</div>;
  }
  if (L('fleet') === 0) return <NotAvailable title="Hosts is not available" why="Your plan does not include this view." />;
  const partner = p.role === 'mssp-partner';
  const rows = partner ? d.hosts.filter((h) => !h.tags.includes('tier-0')) : d.hosts;
  const total = d.hostCount - (partner ? 2 : 0);
  const capped = acc.plan === 'standard' && total > 25;
  const lvl = L('contain');
  return (
    <div>
      <HostsTableView rows={rows.slice(0, surface === 'web' ? 6 : 3)} masked={partner} compact={surface !== 'web'} count={capped ? `25 of ${total} shown` : `${total} hosts`}
        chips={<>{partner ? <span className="rounded-full bg-[#d0e2ff] px-2 font-plex text-[11px] font-semibold text-[#0043ce]">Some fields masked</span> : null}{capped ? <span className="rounded-full bg-[#fcf4d6] px-2 font-plex text-[11px] font-semibold text-[#8e6a00]">Plan limit</span> : null}</>} />
      {partner && surface === 'web' ? <p className="mt-2 font-plex text-xs text-[#525252]">2 tier-0 hosts are handled by {acc.name}’s own SOC and are not listed.</p> : null}
      {lvl >= 2 ? <div className="mt-3 flex flex-wrap items-center gap-2"><span className="font-plex text-[13px] font-semibold text-[#161616]">{rows[0].hostname}</span><Actions lvl={lvl} host={rows[0].hostname} who={p.name} /></div> : null}
    </div>
  );
}

export function Embed() {
  const { s, set } = useStore();
  const [mode, setMode] = React.useState<'draft' | 'live'>('draft');
  const p = PEOPLE.find((x) => x.id === s.person) ?? PEOPLE[0];
  const acc = ACCOUNTS.find((a) => a.id === p.account) ?? ACCOUNTS[0];
  const hasDraft = draftChanges(s).length > 0;
  const ex = hasDraft && mode === 'draft' ? s.draft : s.live;
  const el = s.embedEl;
  const item = GALLERY.find((g) => g.id === el) ?? GALLERY[0];
  const sn = snippets(item);
  const diffs = hasDraft ? CAPABILITIES.filter((c) => effective(s.live, c.id, p.id) !== effective(s.draft, c.id, p.id)) : [];
  const ask = { hosts: 'Which hosts need attention right now?', alerts: 'What came in overnight?', people: 'Who has the most active sessions?', findings: 'What are our worst open findings?' }[el];

  return (
    <>
      <PageHead title="Embed and preview" sub="Pick an element and a customer. See exactly what they get in their React app, on a plain HTML page and inside an AI assistant, then copy the embed code.">
        {hasDraft ? (
          <Tabs value={mode} onValueChange={(v) => setMode(v as 'draft' | 'live')}><TabsList><TabsTrigger value="draft">Your draft</TabsTrigger><TabsTrigger value="live">Live now</TabsTrigger></TabsList></Tabs>
        ) : <Badge variant="success">Showing live</Badge>}
      </PageHead>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs value={el} onValueChange={(v) => set((x) => ({ ...x, embedEl: v }))}>
          <TabsList>{EL.map((e) => <TabsTrigger key={e.id} value={e.id}>{e.label}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Preview as">
        {PEOPLE.map((x) => (
          <button key={x.id} type="button" aria-pressed={s.person === x.id} onClick={() => set((st) => ({ ...st, person: x.id }))}
            className={cn('bg-card hover:bg-accent flex min-h-12 items-center gap-2.5 rounded-lg border py-1.5 pr-4 pl-1.5 text-left shadow-xs', s.person === x.id && 'border-primary ring-primary/30 ring-[3px]')}>
            <span className={cn('grid size-8 place-items-center rounded-md text-sm font-semibold text-white', x.color)}>{x.name[0]}</span>
            <span className="leading-tight"><span className="block text-sm font-medium">{x.name}</span><span className="text-muted-foreground text-xs">{ROLES[x.role]}, {ACCOUNTS.find((a) => a.id === x.account)?.name}</span></span>
          </button>
        ))}
      </div>

      {hasDraft && mode === 'draft' && diffs.length ? (
        <div className="mb-4 flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <span><b>Your draft changes what {p.name} gets.</b> {diffs.map((c) => `${c.name}: ${LEVELS[effective(s.live, c.id, p.id)].label} → ${LEVELS[effective(s.draft, c.id, p.id)].label}.`).join(' ')}{diffs.some((c) => c.id === 'contain') ? ' The Isolate button disappears in all three places.' : ''}</span>
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Card className="gap-0 overflow-hidden py-0">
          <div className="flex h-10 items-center gap-2 border-b px-4 text-sm font-medium"><AppWindow className="text-muted-foreground size-4" />Customer web app<code className="bg-muted text-muted-foreground ml-auto rounded px-1.5 py-0.5 text-[11px]">&lt;{item.react} /&gt;</code></div>
          <div className={cn('flex h-10 items-center gap-2 px-4 font-plex text-[13px] text-[#f4f4f4]', p.account === 'acme-bank' ? 'bg-[#161616]' : 'bg-[#0b3a33]')}><b>{acc.name}</b><span className="text-[#a8a8a8]">Security portal</span><span className="flex-1" /><span>{p.name}</span></div>
          <div className="bg-white p-4"><Render el={el} personId={p.id} ex={ex} surface="web" /></div>
        </Card>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-1">
          <Card className="gap-0 overflow-hidden py-0">
            <div className="flex h-10 items-center gap-2 border-b px-4 text-sm font-medium"><FileCode2 className="text-muted-foreground size-4" />Plain HTML page<code className="bg-muted text-muted-foreground ml-auto rounded px-1.5 py-0.5 text-[11px]">mount.js</code></div>
            <div className="bg-[#fbfaf7] p-4">
              <div className="mb-2 text-xs text-[#777]">intranet.{SEED[p.account].org.domain} / security / status.html</div>
              <Render el={el} personId={p.id} ex={ex} surface="html" />
            </div>
          </Card>
          <Card className="gap-0 overflow-hidden py-0">
            <div className="flex h-10 items-center gap-2 border-b px-4 text-sm font-medium"><Bot className="text-muted-foreground size-4" />AI assistant<code className="bg-muted text-muted-foreground ml-auto rounded px-1.5 py-0.5 text-[11px]">MCP App</code></div>
            <div className="bg-muted/50 flex flex-col gap-3 p-4 text-sm">
              <div className="bg-primary text-primary-foreground self-end rounded-xl rounded-br-sm px-3 py-2">{ask}</div>
              <div className="bg-card self-start rounded-xl rounded-bl-sm border px-3 py-2">{el === 'people' ? 'I can’t show people data here.' : 'Here is the live view:'}</div>
              <div className="overflow-hidden rounded-lg border bg-white"><Render el={el} personId={p.id} ex={ex} surface="ai" /></div>
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card className="gap-3">
          <CardHeader><CardTitle>Why {p.name} sees this</CardTitle></CardHeader>
          <CardContent className="grid gap-2.5 text-sm">
            <div className="flex items-center gap-2"><Info className="text-muted-foreground size-4" />{acc.name} is on the {acc.plan === 'enterprise' ? 'Enterprise' : 'Standard'} plan</div>
            {el === 'findings' ? <div className="flex items-center gap-2"><Info className="text-muted-foreground size-4" />DefectDojo findings: no audience rules yet, so every signed-in customer user can view them</div>
              : CAPABILITIES.filter((c) => (el === 'hosts' ? ['fleet', 'contain'] : el === 'alerts' ? ['triage'] : ['accounts']).includes(c.id)).map((c) => (
                <div key={c.id} className="flex items-center gap-2"><LevelBadge level={effective(ex, c.id, p.id)} short />{c.name}</div>
              ))}
            {el === 'hosts' && p.role === 'mssp-partner' ? <><div className="flex items-center gap-2"><Lock className="text-muted-foreground size-4" />Device owners masked</div><div className="flex items-center gap-2"><Lock className="text-muted-foreground size-4" />Tier-0 hosts left out</div></> : null}
            {el === 'hosts' && acc.plan === 'standard' ? <div className="flex items-center gap-2"><Lock className="text-muted-foreground size-4" />Up to 25 hosts per view</div> : null}
            {el === 'people' ? <div className="flex items-center gap-2"><Lock className="text-muted-foreground size-4" />Never inside AI assistants</div> : null}
          </CardContent>
        </Card>
        <Card className="gap-3">
          <CardHeader><CardTitle>Embed code</CardTitle></CardHeader>
          <CardContent>
            <Tabs defaultValue="react">
              <TabsList><TabsTrigger value="react">React</TabsTrigger><TabsTrigger value="html">HTML</TabsTrigger><TabsTrigger value="mcp">AI assistant</TabsTrigger></TabsList>
              <TabsContent value="react" className="mt-2"><CodeBlock code={sn.react} /></TabsContent>
              <TabsContent value="html" className="mt-2"><CodeBlock code={sn.html} /></TabsContent>
              <TabsContent value="mcp" className="mt-2"><CodeBlock code={sn.mcp} /></TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

import { toast } from 'sonner';
import { ArrowLeft, Copy } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AgentsTable, AlertCard, CarbonButton, FindingsTable, HostsTableView, PeopleTable, RiskCardView } from '@/components/renders';
import { ELEMENTS, REAL, SEED } from '@/data';
import { useStore } from '@/store';
import { PageHead } from './overview';

export interface GalleryItem { id: string; name: string; source: 'DefectDojo' | 'Wazuh' | 'Halvard Security'; real: boolean; description: string; endpoint: string; component: string; status: 'live' | 'review'; version: string; tag: string; react: string; mcp: string; fields: [string, string][] }

export const GALLERY: GalleryItem[] = [
  { id: 'findings', name: 'Findings table', source: 'DefectDojo', real: true, description: 'Open findings by severity, worst first, with where each one is in the code.', endpoint: 'GET /api/v2/findings/', component: 'Facet table', status: 'live', version: '1.0.0', tag: 'defectdojo-findings', react: 'DefectDojoFindings', mcp: 'defectdojo_findings',
    fields: [['Title', 'title'], ['Severity', 'severity'], ['CWE', 'cwe'], ['Active', 'active'], ['Verified', 'verified'], ['Found on', 'date'], ['Where', 'file_path']] },
  { id: 'agents', name: 'Agents table', source: 'Wazuh', real: true, description: 'Every Wazuh agent with its status, OS and group.', endpoint: 'GET /agents', component: 'Facet table', status: 'live', version: '1.0.0', tag: 'wazuh-agents', react: 'WazuhAgents', mcp: 'wazuh_agents',
    fields: [['Agent', 'name'], ['Status', 'status'], ['IP', 'ip'], ['OS', 'os.name'], ['Groups', 'group'], ['Agent version', 'version']] },
  ...ELEMENTS.map((e) => ({ id: e.id, name: e.name, source: 'Halvard Security' as const, real: false, description: e.description, endpoint: e.endpoint, component: e.component, status: e.status === 'live' ? 'live' as const : 'review' as const, version: e.version, tag: e.tag, react: e.react, mcp: e.mcp, fields: [] })),
];

// Package and CVE values from the Halvard seed's reference data (apps/demo-vendor-api/src/seed.ts).
const VULNS = [['CVE-2024-3094', 'xz-utils 5.6.1', '10.0', '5.6.2'], ['CVE-2021-44228', 'Apache Log4j 2.14.1', '10.0', '2.17.1'], ['CVE-2023-38545', 'curl 8.3.0', '9.8', '8.4.0'], ['CVE-2024-4671', 'Google Chrome 124.0', '9.6', '124.0.6367.201'], ['CVE-2024-6387', 'OpenSSH 9.6p1', '8.1', '9.8p1']];

export function ElementPreview({ id, compact }: { id: string; compact?: boolean }) {
  const { s } = useStore();
  const acme = SEED['acme-bank'];
  switch (id) {
    case 'findings': return <FindingsTable limit={compact ? 3 : 8} compact={compact} />;
    case 'agents': return <AgentsTable limit={compact ? 3 : 8} />;
    case 'hosts': return <HostsTableView rows={acme.hosts.slice(0, compact ? 3 : 7)} compact={compact} count={`${acme.hostCount} hosts`} />;
    case 'alerts': return <div className="grid gap-2">{acme.alerts.slice(0, compact ? 1 : 3).map((a) => <AlertCard key={a.id} a={a} button={<CarbonButton tone="ghost">Acknowledge</CarbonButton>} />)}</div>;
    case 'risk': return <RiskCardView host={acme.hosts[0]} caption={{ OS: acme.hosts[0].os, Owner: acme.hosts[0].owner, IP: acme.hosts[0].ip, 'Leave empty': '' }[s.choice.caption] ?? acme.hosts[0].os} />;
    case 'people': return <PeopleTable account="acme-bank" />;
    default: return (
      <div className="overflow-x-auto rounded-md border text-sm">
        <table className="w-full">
          <thead className="bg-muted/50 text-muted-foreground text-left text-xs"><tr><th className="px-3 py-2 font-medium">Vulnerability</th><th className="px-3 py-2 font-medium">CVSS</th><th className="px-3 py-2 font-medium">Fix</th></tr></thead>
          <tbody>
            {VULNS.slice(0, compact ? 3 : 5).map(([cve, pkg, cvss, fix]) => (
              <tr key={cve} className="border-t"><td className="px-3 py-2">{pkg}<span className="text-muted-foreground ml-2 font-mono text-xs">{cve}</span></td><td className="px-3 py-2"><Badge variant={Number(cvss) >= 9 ? 'destructive' : 'warning'}>{cvss}</Badge></td><td className="text-muted-foreground px-3 py-2 text-xs">{fix}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
}

export function Elements() {
  const groups = ['All', 'DefectDojo', 'Wazuh', 'Halvard Security'] as const;
  return (
    <>
      <PageHead title="Elements" sub="Live UI blocks Facet generated from your APIs. Each one is bound to the real business logic, carries its rules with it, and renders the same way in every surface." />
      <Tabs defaultValue="All">
        <TabsList>{groups.map((g) => <TabsTrigger key={g} value={g}>{g}</TabsTrigger>)}</TabsList>
        {groups.map((g) => (
          <TabsContent key={g} value={g} className="mt-3">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {GALLERY.filter((x) => g === 'All' || x.source === g).map((x) => (
                <a key={x.id} href={`#el-${x.id}`} className="bg-card hover:border-primary group flex flex-col overflow-hidden rounded-xl border shadow-sm transition-colors">
                  <div className="bg-muted/40 relative h-44 overflow-hidden border-b p-3">
                    <div className="pointer-events-none origin-top-left scale-[.82]" style={{ width: '122%' }}><ElementPreview id={x.id} compact /></div>
                    <div className="from-card absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t to-transparent" />
                  </div>
                  <div className="flex flex-1 flex-col gap-2 p-4">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{x.name}</span>
                      <span className="flex-1" />
                      {x.status === 'review' ? <Badge variant="warning">Needs review</Badge> : <Badge variant="success">Live</Badge>}
                    </div>
                    <p className="text-muted-foreground text-sm">{x.description}</p>
                    <div className="text-muted-foreground mt-auto flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                      <Badge variant={x.real ? 'aqua' : 'outline'}>{x.source}</Badge>
                      <Badge variant="outline">{x.component}</Badge>
                      <Badge variant="outline">v{x.version}</Badge>
                    </div>
                  </div>
                </a>
              ))}
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

export function snippets(x: GalleryItem) {
  return {
    react: `import { ${x.react} } from '@facet/${x.source === 'Halvard Security' ? 'halvard' : x.source.toLowerCase()}';\n\nexport function Page({ session }) {\n  return <${x.react} session={session} />;\n}`,
    html: `<script type="module" src="https://elements.facet.example/mount.js"></script>\n<facet-element name="${x.tag}" session="…"></facet-element>`,
    mcp: x.mcp.startsWith('(') ? '// People is never offered inside AI assistants (rule: no-ai-assistants).' : `// Exposed by Facet's MCP server as an MCP App tool\n{ "name": "${x.mcp}", "ui": "ui://facet/${x.tag}" }`,
  };
}

export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="bg-muted overflow-x-auto rounded-md p-4 pr-12 font-mono text-xs leading-relaxed">{code}</pre>
      <Button variant="ghost" size="icon" className="absolute top-2 right-2 size-8" aria-label="Copy" onClick={() => navigator.clipboard?.writeText(code).then(() => toast.success('Copied'), () => toast('Copy is not allowed here'))}><Copy /></Button>
    </div>
  );
}

export function ElementDetail({ id }: { id: string }) {
  const x = GALLERY.find((g) => g.id === id);
  if (!x) return <p className="text-muted-foreground">This element does not exist. <a href="#elements" className="underline">Back to elements</a></p>;
  const def = ELEMENTS.find((e) => e.id === id);
  const sn = snippets(x);
  return (
    <>
      <a href="#elements" className="text-muted-foreground hover:text-foreground mb-4 inline-flex items-center gap-1.5 text-sm"><ArrowLeft className="size-4" />Elements</a>
      <PageHead title={x.name} sub={def?.purpose ?? x.description}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={x.real ? 'aqua' : 'outline'}>{x.source}{x.real ? ', real API' : ''}</Badge>
          {x.status === 'review' ? <Badge variant="warning">Needs review</Badge> : <Badge variant="success">Live</Badge>}
          <Badge variant="outline">v{x.version}</Badge>
          <Button size="sm" asChild><a href="#embed">Embed</a></Button>
        </div>
      </PageHead>
      <Tabs defaultValue="preview">
        <TabsList>
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <TabsTrigger value="bindings">{def?.bindings.length ? 'Bindings' : 'Fields'}</TabsTrigger>
          <TabsTrigger value="context">Context</TabsTrigger>
          <TabsTrigger value="code">Embed code</TabsTrigger>
        </TabsList>
        <TabsContent value="preview" className="mt-3">
          <Card><CardContent><ElementPreview id={x.id} /></CardContent></Card>
          <p className="text-muted-foreground mt-2 text-xs">{x.real ? `Rendered from ${x.source}’s real API response (${x.endpoint}), recorded from the local install.` : `Halvard’s own ${x.component} component, fed by ${x.endpoint} through the Facet gateway.`}</p>
        </TabsContent>
        <TabsContent value="bindings" className="mt-3">
          <Card className="py-0">
            <Table>
              <TableHeader><TableRow><TableHead>{def?.bindings.length ? 'Component shows' : 'Column'}</TableHead><TableHead>From the API</TableHead><TableHead>{def?.bindings.length ? 'Conversion' : ''}</TableHead><TableHead className="text-right">{def?.bindings.length ? 'Confidence' : ''}</TableHead></TableRow></TableHeader>
              <TableBody>
                {def?.bindings.length ? def.bindings.map((b) => (
                  <TableRow key={b.shows}>
                    <TableCell className="font-medium">{b.shows}</TableCell><TableCell>{b.from}</TableCell><TableCell className="text-muted-foreground text-xs">{b.transform ?? ''}</TableCell>
                    <TableCell className="text-right">{b.review ? <Badge variant="warning">{Math.round(b.conf * 100)}% · review</Badge> : <span className="font-medium tabular-nums">{Math.round(b.conf * 100)}%</span>}</TableCell>
                  </TableRow>
                )) : x.fields.map(([label, path]) => (
                  <TableRow key={path}><TableCell className="font-medium">{label}</TableCell><TableCell className="font-mono text-xs">{path}</TableCell><TableCell /><TableCell /></TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>
        <TabsContent value="context" className="mt-3">
          <Card>
            <CardHeader><CardTitle>What it is for</CardTitle><CardDescription>Shown to people in the Explain panel and given to AI assistants, so they use the element correctly.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 text-sm">
              <p>{def?.context ?? (x.source === 'DefectDojo' ? `DefectDojo tracks security findings from scanners and reviews. ${REAL.defectdojo.count} findings on ${REAL.defectdojo.products.join(' and ')}. Read only: no action is exposed yet.` : `Wazuh agents run on each monitored device. ${REAL.wazuh.total} agents in this install. Restart and delete exist in the API and stay off until a rule allows them.`)}</p>
              {def?.actions.length ? (
                <div className="grid gap-2">
                  {def.actions.map((a) => (
                    <div key={a.label} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
                      <span className="font-medium">{a.label}</span>
                      <Badge variant={a.kind === 'Destructive' ? 'destructive' : 'secondary'}>{a.kind}</Badge>
                      <Badge variant="outline">{a.reversible ? 'Reversible' : 'Not reversible'}</Badge>
                      <span className="text-muted-foreground text-xs sm:ml-auto">{a.policy}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="code" className="mt-3 grid gap-3">
          <Card className="gap-3"><CardHeader><CardTitle className="text-sm">React</CardTitle></CardHeader><CardContent><CodeBlock code={sn.react} /></CardContent></Card>
          <Card className="gap-3"><CardHeader><CardTitle className="text-sm">Plain HTML</CardTitle></CardHeader><CardContent><CodeBlock code={sn.html} /></CardContent></Card>
          <Card className="gap-3"><CardHeader><CardTitle className="text-sm">AI assistant (MCP App)</CardTitle></CardHeader><CardContent><CodeBlock code={sn.mcp} /></CardContent></Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

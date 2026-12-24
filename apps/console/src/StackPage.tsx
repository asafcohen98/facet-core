// The Stack page: the vendor's whole setup as one picture. What its app is built with, where its API
// runs and how Cordon calls it, how its customers sign in, where permissions and flags come from, which
// AI hosts its customers use, and where the activity log goes. Each part shows whether it answers now
// (the same checks as Integrations). The setup itself lives in one file, cordon.yaml, which the page
// offers to download: from the running install when it was set up by environment settings.
import { Download, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@facet/ui';
import { adminApi, type Health, type StackView } from './api';

const HEALTH_OF: Record<StackView['parts'][number]['id'], string[]> = {
  frontend: [], api: ['backend'], signIn: ['identity'], policy: ['policy'], flags: ['flags'], store: ['audit', 'single-use'], agents: [], audit: ['audit'],
};

function status(part: StackView['parts'][number], health: Health | undefined) {
  const ids = HEALTH_OF[part.id];
  const found = health?.components.filter((c) => ids.includes(c.id)) ?? [];
  if (ids.length === 0 || found.length === 0) return undefined;
  if (found.some((c) => c.status === 'down')) return { variant: 'deny' as const, label: 'not answering', detail: found.find((c) => c.status === 'down')?.detail };
  if (found.some((c) => c.status === 'warn')) return { variant: 'approval' as const, label: 'needs attention', detail: found.find((c) => c.status === 'warn')?.detail };
  return { variant: 'allow' as const, label: 'answering', detail: found[0]?.detail };
}

export function StackPage({ stack, health, onReload, token }: { stack: StackView | undefined; health: Health | undefined; onReload: () => void; token: () => Promise<string> }) {
  const download = async () => {
    const r = await adminApi.stackFile(await token());
    if (!r.ok) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.text], { type: 'text/yaml' }));
    a.download = 'cordon.yaml';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Stack</h1>
          <p className="text-muted-foreground max-w-[80ch] text-sm">
            {stack === undefined ? 'Your setup.' : `How ${stack.product} is set up with Cordon. Each part is checked now.`}{' '}
            {stack?.source.kind === 'file' ? <>Read from <code>{stack.source.path}</code>.</> : 'Set up by environment settings: download it as one file to keep it in your repository.'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onReload} data-testid="stack-refresh"><RefreshCw /> Check again</Button>
          <Button variant="outline" size="sm" onClick={() => void download()} data-testid="stack-download"><Download /> cordon.yaml</Button>
        </div>
      </header>
      <div className="grid gap-3 md:grid-cols-2" data-testid="stack-parts">
        {stack?.parts.map((p) => {
          const s = status(p, health);
          return (
            <Card key={p.id} className="min-w-0" data-testid={`stack-${p.id}`}>
              <CardHeader className="flex flex-row items-start justify-between gap-3">
                <div className="grid gap-1"><CardTitle>{p.name}</CardTitle><CardDescription>{p.kind}</CardDescription></div>
                {s !== undefined && <Badge variant={s.variant}>{s.label}</Badge>}
              </CardHeader>
              <CardContent className="grid gap-2 text-sm">
                {Object.keys(p.facts).length > 0 && (
                  <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
                    {Object.entries(p.facts).map(([k, v]) => (
                      <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="truncate font-mono text-xs leading-5" title={v}>{v}</dd></div>
                    ))}
                  </dl>
                )}
                {s?.detail !== undefined && s.variant !== 'allow' && <p className="text-muted-foreground">{s.detail}</p>}
              </CardContent>
            </Card>
          );
        })}
      </div>
      {stack !== undefined && stack.tenants.length > 0 && (
        <p className="text-muted-foreground text-sm">Customers: {stack.tenants.join(', ')}.</p>
      )}
    </>
  );
}

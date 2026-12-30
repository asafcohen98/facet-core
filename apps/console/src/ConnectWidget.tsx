// Connecting a widget, from the Widgets page. Two steps, each the vendor's own:
//   1. What it shows and may do: pick a record the API offers. Cordon drafts the rules for it with safe
//      defaults (sensitive fields masked or hidden, a person's approval for every agent action) and the
//      admin proposes them; like any change, they apply once a second admin approves on the Rules page.
//   2. How it looks: the vendor's own component, lifted from its app by `widget:extract` in its CI. The
//      page writes the command and the CI step from the stack (cordon.yaml), and the check's result comes
//      back to this page.
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Plus } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, FieldLabel, Input, Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle, NativeSelect } from '@facet/ui';
import { CodeBlock, EmptyState, ErrorAlert } from './components/feedback';
import { adminApi, api, type ApiRecord, type DraftedWidget, type StackView } from './api';

const NEEDS_EXPORT = new Set(['react', 'angular']);

/** The command that lifts the widget, checks it and sends the result to Cordon. */
export function extractCommand(o: { app: string; file: string; exportName: string; framework: string; route: string; pattern: string; apiUrl: string; widgetId: string; openapi?: string; manifest?: string; publicUrl?: string }): string {
  const origin = (() => { try { return new URL(o.apiUrl).origin; } catch { return o.apiUrl; } })();
  const widget = NEEDS_EXPORT.has(o.framework) && o.exportName !== '' ? `${o.file}#${o.exportName}` : o.file;
  return [
    `pnpm widget:extract --app ${o.app} --widget ${widget}`,
    `  --route ${o.route} --pattern ${o.pattern} --api ${origin}`,
    `  --out ${o.app}/dist/cordon/${o.widgetId}.html`,
    `  --check${o.openapi === undefined ? '' : ` --openapi ${o.openapi}`}${o.manifest === undefined ? '' : ` --manifest ${o.manifest}`}`,
    `  --publish ${o.publicUrl ?? 'https://<your Cordon address>'} --source "CI $GITHUB_REF_NAME@$GITHUB_SHA"`,
  ].join(' \\\n');
}

export function ciStep(command: string, widgetId: string): string {
  return [
    `- name: Lift ${widgetId} into AI agents and check it`,
    '  env:',
    '    CORDON_ADMIN_TOKEN: ${{ secrets.CORDON_ADMIN_TOKEN }}',
    '  run: |',
    ...command.split('\n').map((l) => `    ${l}`),
  ].join('\n');
}

export function ConnectWidget({ token, stack, canPropose, className }: { token: () => Promise<string>; stack: StackView | undefined; canPropose: boolean; className?: string }) {
  const [records, setRecords] = useState<ApiRecord[]>();
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState<DraftedWidget>();
  const [proposed, setProposed] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!canPropose) return;
    void (async () => {
      const r = await adminApi.apiRecords(await token());
      if (r.ok) setRecords(r.value.records); else setError(r.error);
    })();
  }, [token, canPropose]);

  const makeDraft = async (rec: ApiRecord) => {
    setBusy(true);
    setProposed(undefined);
    const r = await adminApi.draftWidget(await token(), rec.id);
    setBusy(false);
    if (r.ok) { setDraft(r.value); setError(undefined); } else setError(r.error);
  };
  const propose = async () => {
    if (draft === undefined) return;
    setBusy(true);
    const r = await api.propose(await token(), draft.text, `Connect the ${draft.widgetId} widget (drafted from the API)`);
    setBusy(false);
    if (r.ok) setProposed(draft.widgetId); else setError(r.problems.join(' '));
  };

  const apps = stack?.frontend ?? [];
  const [appIndex, setAppIndex] = useState(0);
  const app = apps[appIndex];
  const [file, setFile] = useState('');
  const [exportName, setExportName] = useState('');
  const [route, setRoute] = useState('');
  const [pattern, setPattern] = useState('');
  const widgetId = draft?.widgetId ?? proposed ?? 'widget';
  const command = useMemo(() => (app === undefined || file === '' || route === '' ? undefined : extractCommand({
    app: app.app, file, exportName, framework: app.framework, route, pattern: pattern === '' ? route : pattern, apiUrl: stack?.api.url ?? '',
    widgetId, ...(stack?.api.openapi === undefined ? {} : { openapi: stack.api.openapi }), ...(stack?.api.manifest === undefined ? {} : { manifest: stack.api.manifest }),
    ...(stack?.publicUrl === undefined ? {} : { publicUrl: stack.publicUrl }),
  })), [app, file, exportName, route, pattern, stack, widgetId]);

  if (!canPropose) return null;
  return (
    <Card className={className} data-testid="connect-widget">
      <CardHeader>
        <CardTitle>Connect a widget</CardTitle>
        <CardDescription>Pick what it shows from your API, propose its rules, then lift your own component for it from your app.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5 text-sm">
        {error !== undefined && <ErrorAlert data-testid="connect-error">{error}</ErrorAlert>}
        <section className="grid gap-2">
          <h2 className="font-medium">1. What it shows and may do</h2>
          {records === undefined ? <EmptyState>Reading your API…</EmptyState> : records.length === 0 ? <EmptyState>Your API offers no records a widget could show.</EmptyState> : (
            <ItemGroup className="divide-y rounded-md border" data-testid="api-records">
              {records.map((r) => (
                <Item key={r.id} role="listitem" size="xs" className="justify-between rounded-none px-3" data-testid={`api-record-${r.id}`}>
                  <ItemContent className="gap-0.5">
                    <ItemTitle>{r.title} <span className="text-muted-foreground font-normal">({r.kind})</span></ItemTitle>
                    <ItemDescription className="text-xs">Reads <code>{r.reads}</code>{r.actions.length > 0 && <>; actions: {r.actions.join(', ')}</>}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {r.inUseAs !== undefined && <Badge variant="allow">shown as {r.inUseAs}</Badge>}
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void makeDraft(r)} data-testid={`draft-${r.id}`}><Plus /> {r.inUseAs === undefined ? 'Draft' : 'Draft another'}</Button>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
          {draft !== undefined && proposed === undefined && (
            <Item variant="outline" size="sm" className="grid gap-2" data-testid="widget-draft">
              <p>Drafted <code>{draft.widgetId}</code>: sensitive fields are masked or hidden, and every action through an agent waits for a person's approval.</p>
              {draft.review.length > 0 && <ul className="list-disc pl-5">{draft.review.map((r, i) => <li key={i}>{r.message}</li>)}</ul>}
              {draft.check.length > 0 && <ul className="text-deny list-disc pl-5">{draft.check.map((c, i) => <li key={i}>{c.path}: {c.message}</li>)}</ul>}
              <div><Button size="sm" disabled={busy || draft.check.length > 0} onClick={() => void propose()} data-testid="propose-widget">Propose these rules</Button></div>
            </Item>
          )}
          {proposed !== undefined && (
            <p className="flex items-center gap-2" data-testid="widget-proposed"><CheckCircle2 className="text-allow size-4" /> Proposed. It applies once a second admin approves it on the Rules page.</p>
          )}
        </section>
        <section className="grid gap-2">
          <h2 className="font-medium">2. How it looks: your own component</h2>
          {apps.length === 0 ? <EmptyState>Describe your app under <code>frontend</code> in cordon.yaml, and this step writes the command for it.</EmptyState> : (
            <>
              <div className="grid gap-2 md:grid-cols-2">
                <Field className="gap-1">
                  <FieldLabel htmlFor="connect-app" className="font-normal">App</FieldLabel>
                  <NativeSelect id="connect-app" value={appIndex} onChange={(e) => setAppIndex(Number(e.target.value))} data-testid="connect-app">
                    {apps.map((a, i) => <option key={a.name} value={i}>{a.name} ({a.framework})</option>)}
                  </NativeSelect>
                </Field>
                <Field className="gap-1"><FieldLabel htmlFor="connect-file" className="font-normal">Component file</FieldLabel><Input id="connect-file" value={file} onChange={(e) => setFile(e.target.value)} placeholder="src/AlertsTable.tsx" data-testid="connect-file" /></Field>
                {app !== undefined && NEEDS_EXPORT.has(app.framework) && (
                  <Field className="gap-1"><FieldLabel htmlFor="connect-export" className="font-normal">Exported name</FieldLabel><Input id="connect-export" value={exportName} onChange={(e) => setExportName(e.target.value)} placeholder="AlertsTable" data-testid="connect-export" /></Field>
                )}
                <Field className="gap-1"><FieldLabel htmlFor="connect-route" className="font-normal">A page it opens at</FieldLabel><Input id="connect-route" value={route} onChange={(e) => setRoute(e.target.value)} placeholder="/teams/northwind/alerts" data-testid="connect-route" /></Field>
                <Field className="gap-1"><FieldLabel htmlFor="connect-pattern" className="font-normal">Its route pattern</FieldLabel><Input id="connect-pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="/teams/:teamId/alerts" data-testid="connect-pattern" /></Field>
              </div>
              {command !== undefined && (
                <div className="grid gap-2">
                  <p>Run it in your CI. The check opens your widget the way an agent does and sends its result here.</p>
                  <CodeBlock data-testid="connect-command">{ciStep(command, widgetId)}</CodeBlock>
                  <p className="text-muted-foreground text-xs">CORDON_ADMIN_TOKEN is a token for someone allowed to propose rule changes, kept in your CI's secrets.</p>
                </div>
              )}
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

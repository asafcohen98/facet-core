// The manifest editor: who sees what (fields × roles), the action rules, and the YAML itself. All three
// edit the same text. It is checked here as you type (the same loader the proxy uses) and checked again
// by the proxy, which applies it to the next render and action and writes the change to the audit log.
import { useMemo, useState } from 'react';
import { parse as parseYaml, parseDocument } from 'yaml';
import { checkManifest, diffManifests, isDelegate, loadManifest, ManifestError, type Finding, type Manifest, type ManifestChange } from '@facet/manifest';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Item, NativeSelect, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, cn } from '@facet/ui';
import { EmptyState } from './components/feedback';
import type { Proposed } from './api';

type Parsed = { ok: true; manifest: Manifest } | { ok: false; problems: string[] };

function parse(text: string): Parsed {
  try {
    return { ok: true, manifest: loadManifest(text) };
  } catch (e) {
    return { ok: false, problems: e instanceof ManifestError ? e.message.split('\n') : [String(e)] };
  }
}

/** Sets one value in the YAML text, keeping its comments. */
function setIn(text: string, path: readonly (string | number)[], value: unknown): string {
  const doc = parseDocument(text);
  if (value === undefined) doc.deleteIn(path);
  else doc.setIn(path, value);
  return doc.toString({ lineWidth: 0 });
}

const fmt = (v: unknown) => (v === undefined ? '' : JSON.stringify(v));

export function ManifestEditor({ applied, roles, openapi, proposer, onPropose }: { applied: string; roles: readonly string[]; openapi: string | undefined; proposer: string; onPropose: (text: string, note: string) => Promise<Proposed> }) {
  const [draft, setDraft] = useState(applied);
  const [base, setBase] = useState(applied);
  const [result, setResult] = useState<Proposed>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // A new manifest from the proxy (first load, or the demo was reset) replaces the draft.
  if (applied !== base) {
    setBase(applied);
    setDraft(applied);
  }

  const parsed = useMemo(() => parse(draft), [draft]);
  const current = useMemo(() => parse(applied), [applied]);
  const changes: ManifestChange[] = parsed.ok && current.ok ? diffManifests(current.manifest, parsed.manifest) : [];
  const m = parsed.ok ? parsed.manifest : undefined;
  const spec = useMemo(() => (openapi === undefined ? undefined : (parseYaml(openapi, { maxAliasCount: 0 }) as unknown)), [openapi]);
  const contract: Finding[] | undefined = m === undefined || spec === undefined ? undefined : checkManifest(m, spec);
  const edit = (path: readonly (string | number)[], value: unknown) => {
    setResult(undefined);
    setDraft((t) => setIn(t, path, value));
  };

  const apply = async () => {
    setBusy(true);
    try {
      const r = await onPropose(draft, note);
      setResult(r);
      if (r.ok) setNote('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
        {m === undefined
          ? <Card><CardContent><EmptyState>Fix the YAML to edit it here again.</EmptyState></CardContent></Card>
          : Object.entries(m.widgets).map(([wid, w]) => (
            <Card key={wid}>
              <CardHeader>
                <CardTitle>{w.title}: who sees what</CardTitle>
                <CardDescription>Click a cell to give or take away a role&apos;s clear view. Fields not listed never leave the proxy.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <Table data-testid={`fields-${wid}`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Field</TableHead>
                      {roles.map((r) => <TableHead key={r}>{r.replace('_', ' ')}</TableHead>)}
                      <TableHead>Everyone else</TableHead>
                      <TableHead>To the model</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {Object.entries(w.fields).map(([fid, f]) => {
                      const clearFor = f.show?.roles ?? roles;
                      return (
                        <TableRow key={fid}>
                          <TableCell className="font-medium">{f.label}</TableCell>
                          {roles.map((r) => {
                            const clear = clearFor.includes(r);
                            const next = clear ? clearFor.filter((x) => x !== r) : [...clearFor, r];
                            return (
                              <TableCell key={r} className="p-1">
                                <Button variant="ghost" size="sm" className="h-auto p-0.5" data-testid={`cell-${wid}-${fid}-${r}`}
                                  onClick={() => edit(['widgets', wid, 'fields', fid, 'show'], next.length === roles.length && roles.every((x) => next.includes(x)) ? undefined : { roles: roles.filter((x) => next.includes(x)) })}
                                  aria-label={`${f.label} for ${r}: ${clear ? 'clear' : f.otherwise}`}>
                                  <Badge variant={clear ? 'allow' : f.otherwise === 'mask' ? 'redacted' : 'deny'}>{clear ? 'clear' : f.otherwise === 'mask' ? 'masked' : 'hidden'}</Badge>
                                </Button>
                              </TableCell>
                            );
                          })}
                          <TableCell className="p-1">
                            <NativeSelect size="sm" width="fit" value={f.otherwise} aria-label={`${f.label}: what everyone else gets`}
                              onChange={(e) => edit(['widgets', wid, 'fields', fid, 'otherwise'], e.target.value)}>
                              <option value="mask">masked</option>
                              <option value="hide">hidden</option>
                            </NativeSelect>
                          </TableCell>
                          <TableCell className="p-1">
                            <Switch checked={f.toModel} aria-label={`${f.label}: sent to the model`} onCheckedChange={(on) => edit(['widgets', wid, 'fields', fid, 'toModel'], on)} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ))}
        {m !== undefined && Object.entries(m.widgets).flatMap(([wid, w]) => Object.entries(w.actions).map(([aid, a]) => (
          <Card key={`${wid}.${aid}`}>
            <CardHeader>
              <CardTitle>{w.title} · {a.label}: rules</CardTitle>
              <CardDescription>
                Needs {[a.requires.permission && `permission ${a.requires.permission}`, a.requires.flag && `flag ${a.requires.flag}`, a.requires.roles && `role ${a.requires.roles.join(' or ')}`].filter(Boolean).join(' and ') || 'nothing extra'}. First matching rule wins; otherwise {a.default}.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2">
              {a.rules.map((r, i) => (
                <Item key={r.id} variant="outline" size="xs" className="grid gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="text-xs">{r.id}</code>
                    {isDelegate(r)
                      ? <Badge variant="mono">asks the backend: {r.delegate.op}</Badge>
                      : (
                        <NativeSelect size="sm" width="fit" value={r.decision} aria-label={`${r.id}: decision`}
                          onChange={(e) => edit(['widgets', wid, 'actions', aid, 'rules', i, 'decision'], e.target.value)}>
                          <option value="allow">allow</option>
                          <option value="approval">needs approval</option>
                          <option value="block">block</option>
                        </NativeSelect>
                      )}
                  </div>
                  {!isDelegate(r) && (
                    <>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {r.when.map((c, j) => {
                          if ('roles' in c) return <Badge key={j} variant="mono">role is {c.roles.join(' or ')}</Badge>;
                          if ('notRoles' in c) return <Badge key={j} variant="mono">role is not {c.notRoles.join(' or ')}</Badge>;
                          if ('flag' in c) return <Badge key={j} variant="mono">flag {c.flag} on</Badge>;
                          return (
                            <span key={j} className="flex items-center gap-1">
                              <code>{c.field} {c.op}</code>
                              {typeof c.value === 'number'
                                ? <Input type="number" className="h-7 w-24 text-xs" value={c.value} data-testid={`rule-${r.id}-${String(j)}`} aria-label={`${r.id}: value`}
                                  onChange={(e) => e.target.value !== '' && Number.isFinite(Number(e.target.value)) && edit(['widgets', wid, 'actions', aid, 'rules', i, 'when', j, 'value'], Number(e.target.value))} />
                                : <code>{typeof c.value === 'object' && c.value !== null && 'from' in c.value ? c.value.from : fmt(c.value)}</code>}
                            </span>
                          );
                        })}
                      </div>
                      <div className="text-muted-foreground text-xs">{r.reason}</div>
                    </>
                  )}
                  {(isDelegate(r) || r.decision === 'approval') && r.approvers !== undefined && <div className="text-muted-foreground text-xs">Approved by {r.approvers.join(' or ')}.</div>}
                </Item>
              ))}
            </CardContent>
          </Card>
        )))}
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
        <Card>
          <CardHeader>
            <CardTitle>config/manifest.billing.yaml</CardTitle>
            <CardDescription>Checked as you type: unknown keys, rules on undeclared inputs and approval rules without approvers are refused.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Why (for the reviewer)" aria-label="Why this change" className="h-8 w-56 text-xs" data-testid="manifest-note" />
              <Button size="sm" disabled={!parsed.ok || changes.length === 0 || busy} onClick={() => void apply()} data-testid="manifest-apply">Propose as {proposer}</Button>
              <Button size="sm" variant="outline" disabled={draft === applied} onClick={() => { setDraft(applied); setResult(undefined); }} data-testid="manifest-discard">Discard changes</Button>
              {parsed.ok
                ? <Badge variant={changes.length === 0 ? 'mono' : 'approval'} data-testid="manifest-status">{changes.length === 0 ? 'no changes' : `${String(changes.length)} change${changes.length === 1 ? '' : 's'}`}</Badge>
                : <Badge variant="deny" data-testid="manifest-status">invalid</Badge>}
            </div>
            {!parsed.ok && (
              <ul className="text-deny grid gap-1 text-xs" data-testid="manifest-problems">
                {parsed.problems.map((p) => <li key={p}><code className="break-all">{p}</code></li>)}
              </ul>
            )}
            {parsed.ok && changes.length > 0 && (
              <ul className="grid gap-1 text-xs" data-testid="manifest-changes">
                {changes.map((c) => (
                  <li key={c.path} className="break-all"><code>{c.path}</code> <span className="text-muted-foreground">{c.change === 'changed' ? `${fmt(c.from)} → ${fmt(c.to)}` : c.change}</span></li>
                ))}
              </ul>
            )}
            {contract !== undefined && (
              <Item variant="outline" size="xs" className="grid gap-1 text-xs" data-testid="manifest-contract">
                <span className="font-medium">
                  Backend contract (the billing API&apos;s OpenAPI){' '}
                  {contract.length === 0 ? <Badge variant="allow">in sync</Badge> : <Badge variant="deny">CI would fail</Badge>}
                </span>
                {contract.map((f) => <span key={`${f.path}:${f.message}`} className={f.level === 'error' ? 'text-deny' : 'text-approval'}><code className="break-all">{f.path}</code> {f.message}</span>)}
              </Item>
            )}
            {result !== undefined && (result.ok
              ? <p className="text-approval text-xs" data-testid="manifest-result">Proposed. Nothing changes until a second admin approves it under Change requests.</p>
              : <p className="text-deny text-xs" data-testid="manifest-result">The proxy refused it: {result.problems.join('; ')}</p>)}
            <Textarea value={draft} onChange={(e) => { setResult(undefined); setDraft(e.target.value); }} spellCheck={false} aria-label="Manifest YAML" data-testid="manifest-yaml"
              aria-invalid={!parsed.ok} className={cn('bg-muted field-sizing-fixed min-h-[640px] resize-y p-3 font-mono text-xs leading-5 md:text-xs', !parsed.ok && 'border-deny')} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

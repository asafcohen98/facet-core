// Element gallery: every element on this page is generated from Halvard's OpenAPI spec, themed only by
// the token set in `?tokens=`, and runs through the Facet gateway with a scoped element session. Reads,
// actions, approvals and the audit log all go to the gateway; the page never holds an upstream key.
import { Alert, Anchor, Container, Group, Loader, SegmentedControl, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { parseSpec, type Action, type Resource } from '@facet/spec-parser';
import {
  ApprovalInbox, AuditTrail, EChart, KpiStat, NotAvailable, ResourceElement, getPath, graphOption, heatmapOption, recordId, timelineOption, titleField,
  type ActionState, type ApprovalView, type AuditEntryView, type ChainVerdictView, type ElementPolicyView,
} from '@facet/ui';
import spec from '../../../../specs/halvard.json' with { type: 'json' };
import { alertTimeline, attackGraph, kpis, techniqueHeatmap } from './derive';
import { GatewayError, GatewaySession, PERSONAS, actionParams, governed, type ActionDecision, type Persona } from './gateway';
import { loadAll, type Loaded } from './load';

const UPSTREAM = 'halvard';
/** Reads go to the gateway's spec-checked read proxy for this upstream. */
export const UPSTREAM_BASE = `/v1/upstreams/${UPSTREAM}`;
const AUDIT_FETCHED = 500;
const AUDIT_SHOWN = 12;
const AUDIT_VIEWS = {
  actions: (e: AuditEntryView) => e.action !== 'read' && e.action !== 'render',
  renders: (e: AuditEntryView) => e.action === 'render',
  all: () => true,
} as const;
type AuditView = keyof typeof AUDIT_VIEWS;

const model = parseSpec(spec);

type ResourceData = { ok: true; loaded: Loaded; policy: ElementPolicyView } | { ok: true; loaded: undefined; policy: ElementPolicyView } | { ok: false; message: string };
type AuditData = { ok: true; verdict: ChainVerdictView; entries: AuditEntryView[] } | { ok: false; message: string };
interface Data {
  readonly resources: Readonly<Record<string, ResourceData>>;
  readonly decisions: readonly ActionDecision[];
  readonly approvals: readonly ApprovalView[] | undefined;
  readonly audit: AuditData;
}
type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: Data; loadedAt: number };
type Notice = { tone: 'info' | 'success' | 'warning' | 'danger'; text: string };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function loadData(gw: GatewaySession): Promise<Data> {
  const settle = async <T,>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> => {
    try {
      return { ok: true, value: await p };
    } catch (e) {
      return { ok: false, message: message(e) };
    }
  };
  // The session itself must work; everything else degrades per element to "not available".
  const { actions } = await gw.get<{ actions: ActionDecision[] }>('/v1/actions');
  const [resources, approvals] = await Promise.all([
    Promise.all(model.resources.map(async (r): Promise<readonly [string, ResourceData]> => {
      // Policy first: an element that may not render for this viewer never reads its data.
      const policy = await settle(gw.get<ElementPolicyView>(`/v1/elements/${UPSTREAM}.${r.id}`));
      if (!policy.ok) return [r.id, policy];
      if (policy.value.decision === 'deny') return [r.id, { ok: true, loaded: undefined, policy: policy.value }];
      // Under a row cap the plan's one page is the whole view.
      const res = await settle(loadAll(UPSTREAM_BASE, r, (url) => gw.get(url), policy.value.maxRows === undefined ? 5 : 1));
      return [r.id, res.ok ? { ok: true, loaded: res.value, policy: policy.value } : res];
    })),
    settle(gw.get<{ approvals: ApprovalView[] }>('/v1/approvals')),
  ]);
  // After the reads, so the log shows them: every read is itself an audited decision.
  const audit = await settle((async () => {
    const verdict = await gw.get<ChainVerdictView>('/v1/audit/verify');
    const after = Math.max(0, verdict.count - AUDIT_FETCHED);
    const { entries } = await gw.get<{ entries: AuditEntryView[] }>(`/v1/audit?after=${String(after)}&limit=${String(AUDIT_FETCHED)}`);
    return { verdict, entries: entries.reverse() };
  })());
  return {
    resources: Object.fromEntries(resources) as Record<string, ResourceData>,
    decisions: actions,
    approvals: approvals.ok ? approvals.value.approvals : undefined,
    audit: audit.ok ? { ok: true, ...audit.value } : audit,
  };
}

export interface GalleryProps {
  readonly tokenSet: string;
  readonly tokenSetNames: readonly string[];
  readonly onTokenSet: (name: string) => void;
  readonly persona: Persona;
  readonly onPersona: (p: Persona) => void;
  /** Pinned clock for relative times and the timeline (screenshots); the real clock otherwise. */
  readonly now?: number;
}

const PERSONA_LABEL: Record<Persona, string> = {
  analyst: 'Analyst (Ana)',
  'soc-lead': 'SOC lead (Sam)',
  partner: 'MSSP partner (Max)',
  'standard-lead': 'SOC lead, Standard plan (Bea)',
};

export function Gallery({ tokenSet, tokenSetNames, onTokenSet, persona, onPersona, now: pinnedNow }: GalleryProps): ReactNode {
  const gw = useMemo(() => new GatewaySession(persona), [persona]);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [running, setRunning] = useState<string | undefined>(undefined);
  const [deciding, setDeciding] = useState<string | undefined>(undefined);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let live = true;
    loadData(gw)
      .then((data) => { if (live) setState({ status: 'ready', data, loadedAt: Date.now() }); })
      .catch((e: unknown) => { if (live) setState({ status: 'error', message: message(e) }); });
    return () => { live = false; };
  }, [gw, version]);

  useEffect(() => { setNotice(undefined); setState({ status: 'loading' }); }, [gw]);

  const data = state.status === 'ready' ? state.data : undefined;
  // Each load re-renders, so the real clock moves with the data it labels.
  const now = pinnedNow ?? (state.status === 'ready' ? state.loadedAt : Date.now());

  /** "hst_48695939" → "acme-app-01": the record's display name, found in the loaded rows. */
  const targetName = useCallback((a: Pick<ApprovalView, 'operationId' | 'pathParams'>): string | undefined => {
    const r = model.resources.find((x) => x.actions.some((y) => y.operationId === a.operationId));
    const d = r === undefined ? undefined : data?.resources[r.id];
    if (r === undefined || d === undefined || !d.ok || d.loaded === undefined) return undefined;
    const id = Object.values(a.pathParams).at(-1);
    const row = d.loaded.rows.find((row, i) => recordId(r, row, i) === id);
    const field = titleField(r.fields);
    const name = row === undefined || field === undefined ? undefined : getPath(row, field.path);
    return typeof name === 'string' ? name : undefined;
  }, [data]);

  const onAction = (r: Resource) => (a: Action, _kind: 'run' | 'request', record?: Record<string, unknown>): void => {
    const params = actionParams(r, a, record);
    if (params === undefined) {
      setNotice({ tone: 'danger', text: `${a.label}: no record selected.` });
      return;
    }
    const target = targetName({ operationId: a.operationId, pathParams: params }) ?? Object.values(params).join(', ');
    setRunning(a.operationId);
    gw.post<{ decision: 'allow' | 'approval'; result?: { ok: boolean; status: number } }>('/v1/actions', { upstream: UPSTREAM, operationId: a.operationId, params })
      .then((res) => {
        if (res.decision === 'approval') {
          setNotice({ tone: 'warning', text: `Approval requested: ${a.label} on ${target}. Nothing runs until an approver signs it.` });
        } else if (res.result?.ok === true) {
          setNotice({ tone: 'success', text: `${a.label} on ${target}: done.` });
        } else {
          setNotice({ tone: 'danger', text: `${a.label} on ${target} failed upstream (${String(res.result?.status ?? '')}).` });
        }
      })
      .catch((e: unknown) => {
        const rule = e instanceof GatewayError && e.rule !== undefined ? ` Rule: ${e.rule}.` : '';
        setNotice({ tone: 'danger', text: `${a.label} on ${target} was refused: ${message(e)}${rule}` });
      })
      .finally(() => { setRunning(undefined); reload(); });
  };

  const onExport = (r: Resource) => (): void => {
    if (r.list === undefined) return;
    gw.download(`/v1/export/${UPSTREAM}${r.list.path}`)
      .then(({ text, filename, type }) => {
        const url = URL.createObjectURL(new Blob([text], { type }));
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        const rows = Math.max(0, text.split('\r\n').filter((l) => l !== '').length - 1);
        setNotice({ tone: 'success', text: `Exported ${String(rows)} ${r.label.toLowerCase()} to ${filename}. The export is in the audit log.` });
      })
      .catch((e: unknown) => setNotice({ tone: 'danger', text: `Export refused: ${message(e)}` }))
      .finally(reload);
  };

  const onDecide = (id: string, verdict: 'approve' | 'reject'): void => {
    setDeciding(id);
    gw.post<{ approval: ApprovalView; result?: { ok: boolean } }>(`/v1/approvals/${encodeURIComponent(id)}/${verdict}`)
      .then((res) => {
        const what = `${res.approval.label} on ${targetName(res.approval) ?? Object.values(res.approval.pathParams).join(', ')}`;
        setNotice(verdict === 'reject'
          ? { tone: 'info', text: `Rejected: ${what}.` }
          : res.result?.ok === true
            ? { tone: 'success', text: `Approved and done: ${what}.` }
            : { tone: 'danger', text: `Approved, but ${what} failed upstream.` });
      })
      .catch((e: unknown) => setNotice({ tone: 'danger', text: `Could not ${verdict}: ${message(e)}` }))
      .finally(() => { setDeciding(undefined); reload(); });
  };

  return (
    <Container size="xl" py="lg" data-testid="gallery" data-token-set={tokenSet} data-persona={persona}>
      <Stack gap="lg">
        <Group justify="space-between" align="flex-end">
          <div>
            <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>Facet Studio · Element gallery</Text>
            <Title order={1} fz="h2">{model.title}</Title>
            <Text c="dimmed" fz="sm" maw={720}>
              Generated from the vendor's OpenAPI spec: {model.stats.operations} operations became {model.stats.resources} resources and {model.stats.actions} actions.
              Labels come from the spec, every call goes through the Facet gateway and its policy, and the look comes only from the selected token set.
            </Text>
          </div>
          <Group gap="lg" align="flex-end">
            <Stack gap={4} align="flex-end">
              <Text fz="xs" c="dimmed">Signed in as</Text>
              <SegmentedControl data-testid="persona-switch" value={persona} onChange={(v) => { if ((PERSONAS as readonly string[]).includes(v)) onPersona(v as Persona); }} data={PERSONAS.map((p) => ({ value: p, label: PERSONA_LABEL[p] }))} />
            </Stack>
            <Stack gap={4} align="flex-end">
              <Text fz="xs" c="dimmed">Token set</Text>
              <SegmentedControl data-testid="token-switch" value={tokenSet} onChange={onTokenSet} data={tokenSetNames.map((n) => ({ value: n, label: n === 'facet' ? 'Facet default' : 'Halvard brand' }))} />
            </Stack>
          </Group>
        </Group>

        {notice === undefined ? null : (
          <Alert color={notice.tone} withCloseButton onClose={() => setNotice(undefined)} data-testid="action-notice" data-tone={notice.tone}>{notice.text}</Alert>
        )}

        {state.status === 'loading' ? (
          <Group gap="xs"><Loader size="sm" /><Text fz="sm" c="dimmed">Loading through the Facet gateway…</Text></Group>
        ) : state.status === 'error' ? (
          <NotAvailable title="Gateway not reachable" reason={`The Facet gateway did not answer (${state.message}). Start the stack with pnpm db:up and pnpm dev.`} />
        ) : (
          <LoadedView data={state.data} now={now} onAction={onAction} onExport={onExport} running={running} onDecide={onDecide} deciding={deciding} targetName={targetName} />
        )}

        <Text fz="xs" c="dimmed">
          Data: fictional Halvard Security demo API, organisation {gw.org === undefined ? 'Acme Bank' : `${gw.org.name} (${gw.org.plan} plan)`}. <Anchor href="/" fz="xs">Back to Studio</Anchor>
        </Text>
      </Stack>
    </Container>
  );
}

interface LoadedViewProps {
  readonly data: Data;
  readonly now: number;
  readonly onAction: (r: Resource) => (a: Action, k: 'run' | 'request', record?: Record<string, unknown>) => void;
  readonly onExport: (r: Resource) => () => void;
  readonly running: string | undefined;
  readonly onDecide: (id: string, verdict: 'approve' | 'reject') => void;
  readonly deciding: string | undefined;
  readonly targetName: (a: ApprovalView) => string | undefined;
}

function LoadedView({ data, now, onAction, onExport, running, onDecide, deciding, targetName }: LoadedViewProps): ReactNode {
  const rowsOf = (id: string) => { const d = data.resources[id]; return d?.ok === true && d.loaded !== undefined ? d.loaded.rows : []; };
  const alerts = rowsOf('alerts');
  const hosts = rowsOf('hosts');
  const k = useMemo(() => kpis(alerts, hosts), [alerts, hosts]);
  const timeline = useMemo(() => timelineOption(alertTimeline(alerts, now), { stacked: true, title: 'Alerts per hour, last 24 hours, by severity' }), [alerts, now]);
  const heat = useMemo(() => heatmapOption(techniqueHeatmap(alerts)), [alerts]);
  const graph = useMemo(() => graphOption(attackGraph(alerts)), [alerts]);
  const states: Record<string, ActionState> = running === undefined ? {} : { [running]: 'running' };
  const pending = data.approvals?.filter((a) => a.status === 'pending').length ?? 0;
  // Every render and read is an audited decision too; by default the panel shows decisions on actions.
  const [auditView, setAuditView] = useState<AuditView>('actions');
  const auditShown = data.audit.ok ? data.audit.entries.filter(AUDIT_VIEWS[auditView]).slice(0, AUDIT_SHOWN) : [];

  return (
    <Stack gap="xl">
      <SimpleGrid cols={{ base: 2, md: 4 }} data-testid="kpis">
        <KpiStat label="Open alerts" value={k.openAlerts} tone="warning" hint={`${String(alerts.length)} alerts in total`} />
        <KpiStat label="Open critical" value={k.openCritical} tone="danger" />
        <KpiStat label="Isolated hosts" value={k.isolatedHosts} tone="info" hint={`of ${String(k.hosts)} hosts`} />
        <KpiStat label="Mean host risk" value={k.meanRisk} tone={k.meanRisk >= 70 ? 'danger' : k.meanRisk >= 40 ? 'warning' : 'success'} hint="0 to 100" />
      </SimpleGrid>

      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
        <Stack gap="xs" data-testid="approvals">
          <Group justify="space-between">
            <Title order={2} fz="h3">Approval requests</Title>
            <Text fz="xs" c="dimmed">{pending} pending</Text>
          </Group>
          {data.approvals === undefined
            ? <NotAvailable reason="Approvals are not part of this session." />
            : <ApprovalInbox approvals={data.approvals.slice(0, 8)} onDecide={onDecide} targetName={targetName} now={now} {...(deciding === undefined ? {} : { busyId: deciding })} />}
        </Stack>
        <Stack gap="xs" data-testid="audit">
          <Group justify="space-between">
            <Title order={2} fz="h3">Audit log</Title>
            {data.audit.ok ? (
              <SegmentedControl
                size="xs"
                data-testid="audit-filter"
                value={auditView}
                onChange={(v) => { if (Object.hasOwn(AUDIT_VIEWS, v)) setAuditView(v as AuditView); }}
                data={[{ value: 'actions', label: 'Actions' }, { value: 'renders', label: 'Renders' }, { value: 'all', label: 'Everything' }]}
              />
            ) : null}
          </Group>
          {data.audit.ok
            ? <AuditTrail verdict={data.audit.verdict} entries={auditShown} now={now} />
            : <NotAvailable reason={data.audit.message} />}
        </Stack>
      </SimpleGrid>

      <Stack gap="xs">
        <Title order={2} fz="h3">Alert timeline</Title>
        <EChart option={timeline} height={240} label="Alerts per hour, last 24 hours, by severity" testId="chart-timeline" />
      </Stack>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
        <Stack gap="xs">
          <Title order={2} fz="h3">MITRE ATT&amp;CK techniques</Title>
          <EChart option={heat} height={380} label="Alerts by MITRE ATT&CK technique and severity" testId="chart-heatmap" />
        </Stack>
        <Stack gap="xs">
          <Title order={2} fz="h3">Hosts under attack</Title>
          <EChart option={graph} height={380} label="Open critical and high alerts: hosts and techniques" testId="chart-graph" />
        </Stack>
      </SimpleGrid>

      {model.resources.map((r) => {
        const d = data.resources[r.id];
        const resource = governed(r, data.decisions);
        return (
          <section key={r.id} data-testid={`resource-${r.id}`}>
            {d === undefined || !d.ok ? <NotAvailable reason={`${r.label} are not available: ${d?.message ?? 'not loaded'}.`} /> : (
              <ResourceElement resource={resource} body={d.loaded?.body} policy={d.policy} now={now} height={360} actionStates={states} onAction={onAction(resource)} onExport={onExport(resource)} />
            )}
            {d?.ok === true && d.loaded?.truncated === true && d.policy.maxRows === undefined ? <Text fz="xs" c="dimmed" mt={4}>Showing the first {d.loaded.rows.length} records.</Text> : null}
          </section>
        );
      })}
    </Stack>
  );
}

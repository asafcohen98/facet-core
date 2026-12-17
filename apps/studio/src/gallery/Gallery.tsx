// M2 element gallery: every element on this page is generated from Halvard's OpenAPI spec and themed
// only by the token set in `?tokens=`. Nothing here is specific to a Halvard component.
import { Alert, Anchor, Container, Group, Loader, SegmentedControl, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { parseSpec, type Action, type Resource } from '@facet/spec-parser';
import { EChart, KpiStat, NotAvailable, ResourceElement, graphOption, heatmapOption, timelineOption } from '@facet/ui';
import spec from '../../../../specs/halvard.json' with { type: 'json' };
import { alertTimeline, attackGraph, kpis, techniqueHeatmap } from './derive';
import { loadAll, type Loaded } from './load';

/** Dev-server proxy to the Halvard API; it adds the API key server-side. The gateway replaces it in M3. */
export const UPSTREAM_BASE = '/upstream/halvard';

const model = parseSpec(spec);

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${String(res.status)} ${res.statusText}`);
  return res.json() as Promise<unknown>;
}

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: Readonly<Record<string, Loaded>> };

export interface GalleryProps {
  readonly tokenSet: string;
  readonly tokenSetNames: readonly string[];
  readonly onTokenSet: (name: string) => void;
  /** Clock for relative times and the timeline; fixed in screenshots. */
  readonly now: number;
}

export function Gallery({ tokenSet, tokenSetNames, onTokenSet, now }: GalleryProps): ReactNode {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [notice, setNotice] = useState<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    Promise.all(model.resources.map(async (r) => [r.id, await loadAll(UPSTREAM_BASE, r, fetchJson)] as const))
      .then((entries) => { if (live) setState({ status: 'ready', data: Object.fromEntries(entries) }); })
      .catch((e: unknown) => { if (live) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, []);

  const onAction = (r: Resource) => (a: Action, kind: 'run' | 'request') => {
    // M2 elements do not write. From M3 every action goes through the gateway proxy and its policy engine.
    setNotice(`${kind === 'request' ? 'Approval request' : 'Action'} "${a.label}" on ${r.singular.toLowerCase()} recorded. It is not sent yet: writes go through the gateway from M3 (${a.method.toUpperCase()} ${a.path}).`);
  };

  return (
    <Container size="xl" py="lg" data-testid="gallery" data-token-set={tokenSet}>
      <Stack gap="lg">
        <Group justify="space-between" align="flex-end">
          <div>
            <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>Facet Studio · Element gallery</Text>
            <Title order={1} fz="h2">{model.title}</Title>
            <Text c="dimmed" fz="sm" maw={720}>
              Generated from the vendor's OpenAPI spec: {model.stats.operations} operations became {model.stats.resources} resources and {model.stats.actions} actions.
              Labels and policies come from the spec; the look comes only from the selected token set.
            </Text>
          </div>
          <Stack gap={4} align="flex-end">
            <Text fz="xs" c="dimmed">Token set</Text>
            <SegmentedControl data-testid="token-switch" value={tokenSet} onChange={onTokenSet} data={tokenSetNames.map((n) => ({ value: n, label: n === 'facet' ? 'Facet default' : 'Halvard brand' }))} />
          </Stack>
        </Group>

        {notice === undefined ? null : (
          <Alert color="info" withCloseButton onClose={() => setNotice(undefined)} data-testid="action-notice">{notice}</Alert>
        )}

        {state.status === 'loading' ? (
          <Group gap="xs"><Loader size="sm" /><Text fz="sm" c="dimmed">Loading from the Halvard API…</Text></Group>
        ) : state.status === 'error' ? (
          <NotAvailable title="Halvard API not reachable" reason={`The demo vendor API did not answer (${state.message}). Start it with pnpm dev.`} />
        ) : (
          <Loadedview data={state.data} now={now} onAction={onAction} />
        )}

        <Text fz="xs" c="dimmed">
          Data: fictional Halvard Security demo API, organisation Acme Bank. <Anchor href="/" fz="xs">Back to Studio</Anchor>
        </Text>
      </Stack>
    </Container>
  );
}

function Loadedview({ data, now, onAction }: { data: Readonly<Record<string, Loaded>>; now: number; onAction: (r: Resource) => (a: Action, k: 'run' | 'request') => void }): ReactNode {
  const alerts = data.alerts?.rows ?? [];
  const hosts = data.hosts?.rows ?? [];
  const k = useMemo(() => kpis(alerts, hosts), [alerts, hosts]);
  const timeline = useMemo(() => timelineOption(alertTimeline(alerts, now), { stacked: true, title: 'Alerts per hour, last 24 hours, by severity' }), [alerts, now]);
  const heat = useMemo(() => heatmapOption(techniqueHeatmap(alerts)), [alerts]);
  const graph = useMemo(() => graphOption(attackGraph(alerts)), [alerts]);

  return (
    <Stack gap="xl">
      <SimpleGrid cols={{ base: 2, md: 4 }} data-testid="kpis">
        <KpiStat label="Open alerts" value={k.openAlerts} tone="warning" hint={`${String(alerts.length)} alerts in total`} />
        <KpiStat label="Open critical" value={k.openCritical} tone="danger" />
        <KpiStat label="Isolated hosts" value={k.isolatedHosts} tone="info" hint={`of ${String(k.hosts)} hosts`} />
        <KpiStat label="Mean host risk" value={k.meanRisk} tone={k.meanRisk >= 70 ? 'danger' : k.meanRisk >= 40 ? 'warning' : 'success'} hint="0 to 100" />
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
        const loaded = data[r.id];
        return (
          <section key={r.id} data-testid={`resource-${r.id}`}>
            {loaded === undefined ? <NotAvailable reason={`${r.label} could not be loaded.`} /> : (
              <ResourceElement resource={r} body={loaded.body} now={now} height={360} onAction={onAction(r)} />
            )}
            {loaded?.truncated === true ? <Text fz="xs" c="dimmed" mt={4}>Showing the first {loaded.rows.length} records.</Text> : null}
          </section>
        );
      })}
    </Stack>
  );
}

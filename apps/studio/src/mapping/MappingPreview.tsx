// Mapping preview (M4): Halvard's own Carbon components, fed by the live Halvard API through the Facet
// gateway, bound only by the generated mapping.json. There is no Halvard-specific glue on this page:
// the components, the resources and every prop come from contracts.json, the spec and mapping.json.
// Stage-3 review (approve / change a binding) arrives with the Studio in M7; this page shows what the
// mapper proposed, how sure it is and why, and what it looks like with real data.
import '@facet-app/demo-vendor-ui/styles.css';
import { Alert, Badge, Card, Container, Group, Loader, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { AlertFeed, HostsTable, RiskCard } from '@facet-app/demo-vendor-ui';
import { bindList, bindRecord, parseMapping, type ComponentMapping } from '@facet/runtime';
import { parseSpec, type Field, type Resource } from '@facet/spec-parser';
import spec from '../../../../specs/halvard.json' with { type: 'json' };
import contractsFile from '../../../../config/components/halvard/contracts.json' with { type: 'json' };
import mappingFile from '../../../../config/mappings/halvard/mapping.json' with { type: 'json' };
import { GatewaySession } from '../gallery/gateway';
import { loadAll } from '../gallery/load';

const model = parseSpec(spec);
const mappings = parseMapping(mappingFile);
const REVIEW = 0.6;
const UPSTREAM_BASE = '/v1/upstreams/halvard';

/** The vendor's components, by contract name. Their props are filled from mapping.json only. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- props are produced by the mapping and checked against the contract in tests
const COMPONENTS: Record<string, ComponentType<any>> = { HostsTable, AlertFeed, RiskCard };

type Contract = { name: string; props: { name: string; description?: string; type: { kind: string; items?: { kind: string; props?: { name: string; description?: string }[] } } }[]; events: { name: string; description?: string }[] };
const contracts = (contractsFile as { components: Contract[] }).components;

/** `now` pins relative times ("5 min ago") for reproducible screenshots, for components whose contract accepts it. */
function acceptsNow(component: string): boolean {
  return contracts.find((c) => c.name === component)?.props.some((p) => p.name === 'now') ?? false;
}

function targetDoc(m: ComponentMapping, target: string): string | undefined {
  const c = contracts.find((x) => x.name === m.component);
  const [head, tail] = target.includes('[].') ? target.split('[].') : [target, undefined];
  const prop = c?.props.find((p) => p.name === head);
  if (tail === undefined) return prop?.description;
  return prop?.type.items?.props?.find((p) => p.name === tail)?.description;
}

function fieldOf(r: Resource | undefined, path: string): Field | undefined {
  return r?.listFields?.find((f) => f.path === path) ?? r?.fields.find((f) => f.path === path);
}

function describeTransform(t: ComponentMapping['bindings'][number]['transform']): string {
  if (!t) return '';
  switch (t.kind) {
    case 'enum':
      return Object.entries(t.map).map(([k, v]) => `${k} → ${String(v)}`).join(', ');
    case 'date':
      return t.to === 'iso8601' ? 'date, normalised' : 'date → milliseconds';
    case 'number-to-label':
      return t.bands.map((b) => `${b.min}+ ${b.label}`).join(', ');
    case 'to-string':
      return 'shown as text';
  }
}

function Confidence({ value }: { value: number }) {
  const color = value >= 0.85 ? 'green' : value >= REVIEW ? 'teal' : 'yellow';
  return (
    <Badge color={color} variant="light" data-testid="confidence">
      {Math.round(value * 100)}%
    </Badge>
  );
}

function MappingTable({ m, resource }: { m: ComponentMapping; resource: Resource | undefined }) {
  const review = new Set(m.review);
  const actions = new Map(resource?.actions.map((a) => [a.operationId, a.label]) ?? []);
  return (
    <Table striped withTableBorder data-testid={`mapping-${m.resource}-${m.component}`}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>{m.component} shows</Table.Th>
          <Table.Th>from {resource?.singular ?? m.resource}</Table.Th>
          <Table.Th>Conversion</Table.Th>
          <Table.Th>Confidence</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {m.bindings.map((b) => (
          <Table.Tr key={b.target} data-binding={b.target} data-review={review.has(b.target) || undefined}>
            <Table.Td>{targetDoc(m, b.target) ?? b.target}</Table.Td>
            <Table.Td>{fieldOf(resource, b.source)?.label ?? b.source}</Table.Td>
            <Table.Td><Text size="sm" c="dimmed">{describeTransform(b.transform)}</Text></Table.Td>
            <Table.Td>
              <Group gap={4}>
                <Confidence value={b.confidence} />
                {review.has(b.target) ? <Badge color="yellow" variant="outline">Review</Badge> : null}
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
        {m.events.map((e) => (
          <Table.Tr key={e.event} data-event={e.event} data-review={review.has(e.event) || undefined}>
            <Table.Td>{contracts.find((c) => c.name === m.component)?.events.find((x) => x.name === e.event)?.description ?? e.event}</Table.Td>
            <Table.Td>Action: {actions.get(e.action) ?? e.action}</Table.Td>
            <Table.Td><Text size="sm" c="dimmed">through the gateway, under its policy</Text></Table.Td>
            <Table.Td>
              <Group gap={4}>
                <Confidence value={e.confidence} />
                {review.has(e.event) ? <Badge color="yellow" variant="outline">Review</Badge> : null}
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
        {m.unbound.targets.map((t) => (
          <Table.Tr key={t.target} data-unbound={t.target}>
            <Table.Td>{targetDoc(m, t.target) ?? t.target}</Table.Td>
            <Table.Td colSpan={3}><Text size="sm" c="dimmed">Left empty: no matching information in the API</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

type Loaded = Record<string, Record<string, unknown>[]>;

export function MappingPreview({ now }: { now?: number }) {
  const gw = useMemo(() => new GatewaySession('soc-lead'), []);
  const [data, setData] = useState<Loaded | undefined>();
  const [error, setError] = useState<string | undefined>();
  const resources = [...new Set(mappings.mappings.map((m) => m.resource))];

  useEffect(() => {
    let live = true;
    (async () => {
      const out: Loaded = {};
      for (const id of resources) {
        const r = model.resources.find((x) => x.id === id);
        if (!r) continue;
        out[id] = (await loadAll(UPSTREAM_BASE, r, (url) => gw.get(url), 1)).rows;
      }
      if (live) setData(out);
    })().catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [gw]);

  const total = mappings.mappings.reduce((n, m) => n + m.bindings.length + m.events.length, 0);
  const toReview = mappings.mappings.reduce((n, m) => n + m.review.length, 0);

  return (
    <Container size="xl" py="xl">
      <Stack gap="lg">
        <Stack gap={4}>
          <Title order={1}>Your components, bound to your API</Title>
          <Text c="dimmed">
            Facet read {mappings.library.name}'s component contracts and the {mappings.spec.title} spec and proposed{' '}
            <b data-testid="binding-count">{total}</b> bindings, <b data-testid="review-count">{toReview}</b> of them flagged for your review. No
            glue code: the previews below are your own components with live data.
          </Text>
        </Stack>
        {error ? <Alert color="red" title="Could not load data">{error}</Alert> : null}
        {mappings.mappings.map((m) => {
          const resource = model.resources.find((r) => r.id === m.resource);
          const Component = COMPONENTS[m.component];
          const rows = data?.[m.resource];
          const props = rows === undefined ? undefined : m.mode === 'list' ? bindList(rows, m) : rows[0] ? bindRecord(rows[0], m) : undefined;
          return (
            <Card key={`${m.resource}-${m.component}`} withBorder padding="lg">
              <Stack gap="md">
                <Group justify="space-between">
                  <Title order={3}>
                    {m.component} ← {resource?.label ?? m.resource}
                  </Title>
                  <Badge variant="light">{m.mode === 'list' ? 'one row per record' : 'one record'}</Badge>
                </Group>
                <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
                  <MappingTable m={m} resource={resource} />
                  <div data-testid={`preview-${m.resource}-${m.component}`} style={{ overflow: 'auto', maxHeight: 520 }}>
                    {props && Component ? <Component {...props} {...(now !== undefined && acceptsNow(m.component) ? { now } : {})} /> : <Loader size="sm" />}
                  </div>
                </SimpleGrid>
              </Stack>
            </Card>
          );
        })}
      </Stack>
    </Container>
  );
}

// Mapping preview (M4, M4b): Halvard's own Carbon components, fed by the live Halvard API through the Facet
// gateway, bound only by the published mapping the gateway serves for each element version. There is no
// Halvard-specific glue on this page: components, resources and props come from the vendor's contracts,
// the synced spec and the mapping. After a contract sync (M4b) the page follows the new version with no
// code change; `?pin=1.0.0` shows what an embed pinned to that version receives.
// Stage-3 review (approve / change a binding) arrives with the Studio in M7.
import '@facet-app/demo-vendor-ui/styles.css';
import { Alert, Badge, Card, Container, Group, List, Loader, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import * as halvardUi100 from '@facet-app/demo-vendor-ui';
import * as halvardUi110 from '@facet-app/demo-vendor-ui/next';
import { bindList, bindRecord, type ComponentMapping } from '@facet/runtime';
import { humanize, parseSpec, type ApiModel, type Field, type Resource } from '@facet/spec-parser';
import { GatewaySession } from '../gallery/gateway';
import { loadAll } from '../gallery/load';

const REVIEW = 0.6;
const CONFIG_PATH = '/api/studio/config';

/**
 * The vendor's component library releases this Studio can render, by version. A mapping names the
 * library version it was made for, so an embed pinned to an older element version keeps its components.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- props are produced by the mapping and checked against the contract in tests
type AnyComponent = ComponentType<any>;
const LIBRARIES: Record<string, Record<string, AnyComponent>> = {
  '0.0.0': { HostsTable: halvardUi100.HostsTable, AlertFeed: halvardUi100.AlertFeed, RiskCard: halvardUi100.RiskCard },
  '1.1.0': { HostsTable: halvardUi110.HostsTable, AlertFeed: halvardUi110.AlertFeed, RiskCard: halvardUi110.RiskCard },
};

type Contract = { name: string; props: { name: string; description?: string; type: { kind: string; items?: { kind: string; props?: { name: string; description?: string }[] } } }[]; events: { name: string; description?: string }[] };
type Change = { kind: string; resource?: string; component?: string; field?: string; value?: string; from?: string; to?: string; action?: string; event?: string; prop?: string };
type Review = { kind: 'mapping' | 'classify'; pair: string; target?: string; reason: string; opened: string; change?: Change };
type ElementInfo = { element: string; resource: string; title: string; version: string; changelog: { version: string; date: string; note: string }[] };
type StudioConfig = { upstream: string; spec: unknown; contracts: { library: string; libraryVersion: string; components: Contract[] }; elements: ElementInfo[]; reviews: Review[] };
type Published = { element: string; version: string; current: boolean; spec: { title: string; version: string }; library: { name: string; version: string }; mappings: ComponentMapping[] };

let contracts: Contract[] = [];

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

/** A prop path the current contracts no longer describe (an older version's), in words: `rows[].name` → "Name". */
const targetLabel = (target: string): string => humanize(target.split(/\[\]\.|\./).at(-1) ?? target);

/**
 * A sync review item in business words (principle 8): what changed and what the PM decides.
 * Falls back to sync's own text for change kinds without a sentence here.
 */
function reviewText(r: Review, model: ApiModel | undefined, published: readonly Published[]): string {
  const c = r.change;
  const resource = model?.resources.find((x) => x.id === (c?.resource ?? r.pair.split(':')[0]));
  const label = (path: string | undefined) => (path === undefined ? '' : (fieldOf(resource, path)?.label ?? humanize(path)));
  const m = published.flatMap((p) => p.mappings).find((x) => `${x.resource}:${x.component}` === r.pair);
  const shows = m && r.target ? (targetDoc(m, r.target)?.replace(/\.$/, '') ?? targetLabel(r.target)) : undefined;
  switch (c?.kind) {
    case 'field-added':
      return `${resource?.label ?? r.pair} now include "${label(c.field)}". It stays hidden everywhere until you classify it.`;
    case 'enum-value-removed':
    case 'enum-value-added':
      return `${label(c.field)} ${c.kind === 'enum-value-removed' ? 'no longer has the' : 'has a new'} value "${c.value ?? ''}"${shows ? `, which ${m?.component} shows as "${shows}"` : ''}. Confirm how ${m?.component ?? 'the component'} should show it. Until you do, the current version keeps serving.`;
    case 'field-removed':
      return `${resource?.singular ?? 'The record'} no longer has "${label(c.field)}"${shows ? `, which ${m?.component} shows as "${shows}"` : ''}. Choose another source or leave it empty. Until you do, the current version keeps serving.`;
    case 'type-changed':
      return `"${label(c.field)}" changed kind${shows ? ` and ${m?.component} shows it as "${shows}"` : ''}. Confirm the binding. Until you do, the current version keeps serving.`;
    case 'action-removed':
      return `The action behind "${r.target ?? ''}" is gone from the API. Until you decide, the current version keeps serving.`;
    default:
      return r.reason;
  }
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
            <Table.Td>{targetDoc(m, b.target) ?? targetLabel(b.target)}</Table.Td>
            <Table.Td>{fieldOf(resource, b.source)?.label ?? humanize(b.source)}</Table.Td>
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
            <Table.Td>{targetDoc(m, t.target) ?? targetLabel(t.target)}</Table.Td>
            <Table.Td colSpan={3}><Text size="sm" c="dimmed">Left empty: no matching information in the API</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

type Loaded = { config: StudioConfig; model: ApiModel; published: Published[]; rows: Record<string, Record<string, unknown>[]> };

function pinFromUrl(): string | undefined {
  const p = new URLSearchParams(window.location.search).get('pin');
  return p !== null && /^\d+\.\d+\.\d+$/.test(p) ? p : undefined;
}

export function MappingPreview({ now }: { now?: number }) {
  const pin = useMemo(pinFromUrl, []);
  const gw = useMemo(() => new GatewaySession('soc-lead', undefined, undefined, pin), [pin]);
  const [data, setData] = useState<Loaded | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let live = true;
    (async () => {
      const res = await fetch(CONFIG_PATH);
      if (!res.ok) throw new Error('Could not read the Facet configuration.');
      const config = (await res.json()) as StudioConfig;
      contracts = config.contracts.components;
      const model = parseSpec(config.spec);
      const published: Published[] = [];
      for (const e of config.elements) {
        try {
          published.push(await gw.get<Published>(`/v1/elements/${encodeURIComponent(e.element)}/mapping`));
        } catch {
          /* element without a published mapping */
        }
      }
      const rows: Loaded['rows'] = {};
      for (const p of published) {
        const r = model.resources.find((x) => x.id === p.mappings[0]?.resource);
        if (r) rows[r.id] = (await loadAll(`/v1/upstreams/${config.upstream}`, r, (url) => gw.get(url), 1)).rows;
      }
      if (live) setData({ config, model, published, rows });
    })().catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [gw]);

  const mappings = data?.published.flatMap((p) => p.mappings.map((m) => ({ m, p }))) ?? [];
  const total = mappings.reduce((n, { m }) => n + m.bindings.length + m.events.length, 0);
  const toReview = mappings.reduce((n, { m }) => n + m.review.length, 0);
  const reviews = data?.config.reviews ?? [];
  const library = data?.published[0]?.library;

  return (
    <Container size="xl" py="xl">
      <Stack gap="lg">
        <Stack gap={4}>
          <Title order={1}>Your components, bound to your API</Title>
          {data ? (
            <Text c="dimmed">
              Facet read {library?.name ?? 'your library'}'s component contracts and the {data.model.title} spec and proposed{' '}
              <b data-testid="binding-count">{total}</b> bindings, <b data-testid="review-count">{toReview}</b> of them flagged for your review. No
              glue code: the previews below are your own components with live data.
            </Text>
          ) : null}
          {pin ? (
            <Alert color="blue" title={`Pinned to version ${pin}`} data-testid="pinned">
              This is what an embed built for version {pin} receives: its own mapping, its own components, and the API's answers translated back to the
              shape it was built for.
            </Alert>
          ) : null}
        </Stack>
        {error ? <Alert color="red" title="Could not load data">{error}</Alert> : null}
        {reviews.length ? (
          <Alert color="yellow" title="Contract changes waiting for you" data-testid="sync-reviews">
            <List size="sm">
              {reviews.map((r, i) => (
                <List.Item key={i} data-review-kind={r.kind}>
                  <b>{r.kind === 'classify' ? 'Classify a new field. ' : 'Review a binding. '}</b>
                  {reviewText(r, data?.model, data?.published ?? [])}
                </List.Item>
              ))}
            </List>
          </Alert>
        ) : null}
        {!data && !error ? <Loader size="sm" /> : null}
        {mappings.map(({ m, p }) => {
          const resource = data?.model.resources.find((r) => r.id === m.resource);
          const Component = LIBRARIES[p.library.version]?.[m.component];
          const rows = data?.rows[m.resource];
          const props = rows === undefined ? undefined : m.mode === 'list' ? bindList(rows, m) : rows[0] ? bindRecord(rows[0], m) : undefined;
          return (
            <Card key={`${m.resource}-${m.component}`} withBorder padding="lg" data-element={p.element} data-element-version={p.version}>
              <Stack gap="md">
                <Group justify="space-between">
                  <Title order={3}>
                    {m.component} ← {resource?.label ?? m.resource}
                  </Title>
                  <Group gap={6}>
                    <Badge variant="outline" data-testid="element-version">{p.element} {p.version}</Badge>
                    <Badge variant="light">{m.mode === 'list' ? 'one row per record' : 'one record'}</Badge>
                  </Group>
                </Group>
                <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="lg">
                  <MappingTable m={m} resource={resource} />
                  <div data-testid={`preview-${m.resource}-${m.component}`} style={{ overflow: 'auto', maxHeight: 520 }}>
                    {!Component ? (
                      <Alert color="red" title="Component not available">
                        {m.component} from library version {p.library.version} is not installed in this Studio.
                      </Alert>
                    ) : props ? (
                      <Component {...props} {...(now !== undefined && acceptsNow(m.component) ? { now } : {})} />
                    ) : (
                      <Loader size="sm" />
                    )}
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

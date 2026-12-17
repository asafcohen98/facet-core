// The "Explain" affordance every element carries: the vendor-approved business context from the
// element's manifest, word for word, plus what this viewer sees of each field. Text is rendered as
// text (principle 5); nothing here comes from a model at request time (principle 1).
import { Badge, Button, Divider, Drawer, Group, List, Stack, Table, Text, Title } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import type { Explanation } from '@facet/runtime';
import type { FieldTreatmentView } from './policy';

const CLASSIFICATION_LABEL: Record<string, string> = {
  public: 'Public', internal: 'Internal', pii: 'Personal data', secret: 'Secret', 'security-sensitive': 'Security-sensitive',
};
const TREATMENT_LABEL: Record<FieldTreatmentView, string> = { clear: 'Shown', masked: 'Masked for you', hidden: 'Hidden for you' };
const REVERSIBLE_LABEL = { yes: 'Reversible', no: 'Not reversible', unknown: 'Reversibility unknown' } as const;

export interface ExplainPanelProps {
  readonly explanation: Explanation;
  /** What this viewer sees of each field, from the gateway's render decision. */
  readonly fields?: Readonly<Record<string, FieldTreatmentView>>;
}

export function ExplainContent({ explanation: e, fields }: ExplainPanelProps): ReactNode {
  const actionLabel = (id: string) => e.actions.find((a) => a.operationId === id)?.label ?? id;
  return (
    <Stack gap="md" data-facet-explain={e.element}>
      <div>
        <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>What this is for</Text>
        <Text data-explain="purpose">{e.purpose}</Text>
      </div>
      {e.whenToUse.length === 0 ? null : (
        <div>
          <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>When to use it</Text>
          <List size="sm" data-explain="when-to-use">{e.whenToUse.map((w) => <List.Item key={w}>{w}</List.Item>)}</List>
        </div>
      )}
      <div>
        <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>Business context</Text>
        <Text fz="sm" data-explain="business-context">{e.businessContext}</Text>
      </div>
      {e.actions.length === 0 ? null : (
        <Stack gap="sm">
          <Divider />
          <Title order={4} fz="md">Actions</Title>
          {e.actions.map((a) => (
            <Stack key={a.operationId} gap={4} data-explain-action={a.operationId}>
              <Group gap="xs">
                <Text fw={600} data-explain="label">{a.label}</Text>
                <Badge size="xs" variant="light" color={a.reversibility.reversible === 'yes' ? 'success' : a.reversibility.reversible === 'no' ? 'danger' : 'gray'} tt="none">
                  {REVERSIBLE_LABEL[a.reversibility.reversible]}{a.reversibility.undoWith === undefined ? '' : ` with ${actionLabel(a.reversibility.undoWith)}`}
                </Badge>
              </Group>
              <Text fz="sm" data-explain="action-purpose">{a.purpose}</Text>
              {a.preconditions.length === 0 ? null : <Text fz="sm" c="dimmed">Before you start: {a.preconditions.join(' ')}</Text>}
              {a.sideEffects.length === 0 ? null : <Text fz="sm" c="dimmed">What happens: {a.sideEffects.join(' ')}</Text>}
              <Text fz="sm" c="dimmed" data-explain="blast-radius">Reach: {a.blastRadius}</Text>
              {a.reversibility.note === undefined ? null : <Text fz="sm" c="dimmed">{a.reversibility.note}</Text>}
            </Stack>
          ))}
        </Stack>
      )}
      <Divider />
      <Title order={4} fz="md">Fields</Title>
      <Table fz="sm" verticalSpacing={4} data-explain="fields">
        <Table.Thead>
          <Table.Tr><Table.Th>Field</Table.Th><Table.Th>Kind of data</Table.Th>{fields === undefined ? null : <Table.Th>For you</Table.Th>}</Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {e.fields.map((f) => {
            const t = fields?.[f.path] ?? 'hidden';
            return (
              <Table.Tr key={f.path} data-field={f.path} data-classification={f.classification} {...(fields === undefined ? {} : { 'data-treatment': t })}>
                <Table.Td>{f.label}</Table.Td>
                <Table.Td>{CLASSIFICATION_LABEL[f.classification] ?? f.classification}</Table.Td>
                {fields === undefined ? null : <Table.Td {...(t === 'clear' ? {} : { c: 'dimmed' })}>{TREATMENT_LABEL[t]}</Table.Td>}
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      <Divider />
      <Text fz="xs" c="dimmed" data-explain="lifecycle">
        Version {e.version} · {e.status === 'approved' ? 'Approved' : e.status === 'deprecated' ? 'Deprecated' : 'Draft'}
        {e.approvedBy === undefined ? '' : ` by ${e.approvedBy}`}
        {e.approvedAt === undefined ? '' : ` on ${e.approvedAt.slice(0, 10)}`} · Owner: {e.owner}
        {e.deprecatedOn === undefined ? '' : ` · Retires on ${e.deprecatedOn}`}
      </Text>
    </Stack>
  );
}

/** An "Explain" button that opens the approved business context in a side panel. */
export function ExplainPanel(props: ExplainPanelProps): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="subtle" onClick={() => setOpen(true)} data-testid="explain-open" aria-haspopup="dialog">Explain</Button>
      <Drawer opened={open} onClose={() => setOpen(false)} position="right" size="md" title={<Title order={3} fz="h4">{props.explanation.title}</Title>} data-testid="explain-panel">
        <ExplainContent {...props} />
      </Drawer>
    </>
  );
}

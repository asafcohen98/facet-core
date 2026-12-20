// One record as a card: title from the record's name field, every field labelled from the spec,
// and the resource's item actions underneath.
import { Group, Paper, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';
import type { Action, Resource } from '@facet/spec-parser';
import { ActionButton, type ActionState } from './ActionButton';
import { FieldValue } from './FieldValue';
import { getPath, titleField } from './format';

export interface DetailCardProps {
  readonly resource: Resource;
  readonly record: Record<string, unknown>;
  /** Policy state per action operationId; actions without one use their inferred policy. */
  readonly actionStates?: Readonly<Record<string, ActionState>>;
  readonly onAction?: (action: Action, kind: 'run' | 'request') => void;
  readonly now?: number;
  /** Hide fields (by path) the viewer may not see; masking by classification arrives with policies (M3b). */
  readonly hiddenFields?: readonly string[];
  /** Buttons confirm before calling onAction (default). */
  readonly confirmActions?: boolean;
}

export function DetailCard({ resource, record, actionStates = {}, onAction, now, hiddenFields = [], confirmActions = true }: DetailCardProps): ReactNode {
  const nameField = titleField(resource.fields);
  const name = nameField === undefined ? undefined : getPath(record, nameField.path);
  const title = typeof name === 'string' || typeof name === 'number' ? String(name) : resource.singular;
  const fields = resource.fields.filter((f) => f !== nameField && f.kind !== 'object' && !hiddenFields.includes(f.path));
  const itemActions = resource.actions.filter((a) => a.scope === 'item');
  return (
    <Paper withBorder radius="md" p="lg" data-facet-element="detail" data-resource={resource.id}>
      <Stack gap="md">
        <div>
          <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{resource.singular}</Text>
          <Title order={3} fz="h4">{title}</Title>
        </div>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" verticalSpacing="sm">
          {fields.map((f) => (
            <div key={f.path}>
              <Text fz="xs" c="dimmed" mb={2}>{f.label}</Text>
              <FieldValue field={f} value={getPath(record, f.path)} {...(now === undefined ? {} : { now })} />
            </div>
          ))}
        </SimpleGrid>
        {itemActions.length === 0 ? null : (
          <Group gap="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
            {itemActions.map((a) => (
              <ActionButton
                key={a.operationId}
                action={a}
                state={actionStates[a.operationId] ?? a.policy}
                target={title}
                reason={a.policyReason}
                confirm={confirmActions}
                onConfirm={(kind) => onAction?.(a, kind)}
              />
            ))}
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

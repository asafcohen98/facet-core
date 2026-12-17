// "Spec in, element out": a resource from the parsed spec plus its data → a working element.
// Collections render as a table with a detail card for the selected row; singletons as a card.
import { Group, Stack, Text, Title } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import type { Action, Resource } from '@facet/spec-parser';
import { ActionButton, type ActionState } from './ActionButton';
import { DataTable } from './DataTable';
import { DetailCard } from './DetailCard';
import { itemsAt, recordId } from './format';
import { NotAvailable } from './NotAvailable';

export interface ResourceElementProps {
  readonly resource: Resource;
  /** The list (or singleton) response body as the API returned it. */
  readonly body: unknown;
  readonly actionStates?: Readonly<Record<string, ActionState>>;
  readonly onAction?: (action: Action, kind: 'run' | 'request', record?: Record<string, unknown>) => void;
  readonly now?: number;
  readonly height?: number;
}

export function ResourceElement({ resource, body, actionStates = {}, onAction, now, height }: ResourceElementProps): ReactNode {
  const rows = resource.list === undefined ? [] : itemsAt(body, resource.list.itemsPath);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const nowProp = now === undefined ? {} : { now };

  if (resource.kind === 'singleton') {
    const record = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
    return record === undefined ? <NotAvailable reason="No data was returned." /> : <DetailCard resource={resource} record={record} {...nowProp} />;
  }
  if (resource.list === undefined) {
    return <NotAvailable reason={`${resource.label} cannot be listed through this API.`} />;
  }

  const index = rows.findIndex((r, i) => recordId(resource, r, i) === selected);
  const record = index === -1 ? rows[0] : rows[index];
  const collectionActions = resource.actions.filter((a) => a.scope === 'collection');

  return (
    <Stack gap="sm" data-facet-element="resource" data-resource={resource.id}>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2} fz="h3">{resource.label}</Title>
          {resource.description === undefined ? null : <Text fz="sm" c="dimmed">{resource.description}</Text>}
        </div>
        <Group gap="xs">
          <Text fz="xs" c="dimmed">{rows.length} shown</Text>
          {collectionActions.map((a) => (
            <ActionButton key={a.operationId} action={a} state={actionStates[a.operationId] ?? a.policy} reason={a.policyReason} size="xs" onConfirm={(k) => onAction?.(a, k)} />
          ))}
        </Group>
      </Group>
      <DataTable resource={resource} rows={rows} onRowClick={(_r, id) => setSelected(id)} selectedId={record === undefined ? undefined : recordId(resource, record, Math.max(index, 0))} {...nowProp} {...(height === undefined ? {} : { height })} />
      {record === undefined ? null : (
        <DetailCard resource={resource} record={record} actionStates={actionStates} onAction={(a, k) => onAction?.(a, k, record)} {...nowProp} />
      )}
    </Stack>
  );
}

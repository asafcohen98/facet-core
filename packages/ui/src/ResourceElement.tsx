// "Spec in, element out": a resource from the parsed spec plus its data → a working element.
// Collections render as a table with a detail card for the selected row; singletons as a card.
import { Badge, Button, Group, Stack, Text, Title, Tooltip } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import type { Action, Resource } from '@facet/spec-parser';
import { ActionButton, type ActionState } from './ActionButton';
import { DataTable } from './DataTable';
import { DetailCard } from './DetailCard';
import { itemsAt, recordId } from './format';
import { ExplainPanel } from './ExplainPanel';
import { NotAvailable } from './NotAvailable';
import { maskedFields, resourceFor, type ElementPolicyView } from './policy';

export interface ResourceElementProps {
  readonly resource: Resource;
  /** The list (or singleton) response body as the API returned it. */
  readonly body: unknown;
  readonly actionStates?: Readonly<Record<string, ActionState>>;
  readonly onAction?: (action: Action, kind: 'run' | 'request', record?: Record<string, unknown>) => void;
  readonly now?: number;
  readonly height?: number;
  /** The gateway's render decision for this viewer: deny shows "not available", mask explains itself. */
  readonly policy?: ElementPolicyView;
  /** Download the list as CSV through the gateway (shown only when policy allows export). */
  readonly onExport?: () => void;
  /** Buttons confirm before calling onAction (default). Off when the caller confirms itself. */
  readonly confirmActions?: boolean;
}

export function ResourceElement({ resource: specResource, body, actionStates = {}, onAction, now, height, policy, onExport, confirmActions = true }: ResourceElementProps): ReactNode {
  const resource = resourceFor(specResource, policy);
  const rows = resource.list === undefined ? [] : itemsAt(body, resource.list.itemsPath);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const nowProp = now === undefined ? {} : { now };

  if (policy?.decision === 'deny') {
    return <NotAvailable title={`${specResource.label} not available`} reason={policy.reason ?? 'This element is not available to you.'} />;
  }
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
  const masked = maskedFields(policy);
  const copyRestricted = policy?.copy?.allowed === false;
  const exportAllowed = policy?.export?.allowed === true;
  const maskedLabels = masked.map((p) => specResource.fields.find((f) => f.path === p)?.label ?? p);

  return (
    <Stack
      gap="sm"
      data-facet-element="resource"
      data-resource={resource.id}
      data-decision={policy?.decision}
      // A deterrent, not a control: what the viewer can see they can always retype or photograph.
      {...(copyRestricted ? { 'data-copy': 'restricted', style: { userSelect: 'none' as const }, onCopy: (e: { preventDefault: () => void }) => e.preventDefault() } : {})}
    >
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2} fz="h3">{resource.label}</Title>
          {resource.description === undefined ? null : <Text fz="sm" c="dimmed">{resource.description}</Text>}
        </div>
        <Group gap="xs">
          {masked.length === 0 ? null : (
            <Tooltip label={`Masked for your role: ${maskedLabels.join(', ')}`} withArrow>
              <Badge size="sm" variant="light" color="info" tt="none" data-testid="masked-badge">Some fields masked</Badge>
            </Tooltip>
          )}
          <Text fz="xs" c="dimmed" data-testid="rows-shown">{rows.length} shown{policy?.maxRows === undefined ? '' : ` (up to ${String(policy.maxRows)} on your plan)`}</Text>
          {policy?.explain === undefined ? null : <ExplainPanel explanation={policy.explain} {...(policy.fields === undefined ? {} : { fields: policy.fields })} />}
          {policy === undefined ? null : exportAllowed ? (
            <Button size="xs" variant="default" onClick={() => onExport?.()} data-testid="export">Export CSV</Button>
          ) : (
            <Tooltip label="Exporting this list is not part of your access." withArrow>
              <Button size="xs" variant="default" data-disabled data-testid="export" onClick={(e) => e.preventDefault()} aria-disabled>Export CSV</Button>
            </Tooltip>
          )}
          {collectionActions.map((a) => (
            <ActionButton key={a.operationId} action={a} state={actionStates[a.operationId] ?? a.policy} reason={a.policyReason} size="xs" confirm={confirmActions} onConfirm={(k) => onAction?.(a, k)} />
          ))}
        </Group>
      </Group>
      <DataTable resource={resource} rows={rows} onRowClick={(_r, id) => setSelected(id)} selectedId={record === undefined ? undefined : recordId(resource, record, Math.max(index, 0))} {...nowProp} {...(height === undefined ? {} : { height })} />
      {record === undefined ? null : (
        <DetailCard resource={resource} record={record} actionStates={actionStates} confirmActions={confirmActions} onAction={(a, k) => onAction?.(a, k, record)} {...nowProp} />
      )}
    </Stack>
  );
}

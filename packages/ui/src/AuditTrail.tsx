// The tenant's audit log with its chain verdict (the facet.audit element). Every decision is shown
// with the rule that made it. Text only.
import { Alert, Badge, Group, Paper, Stack, Table, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { relativeTime } from './format';

export interface AuditEntryView {
  readonly seq: number;
  readonly at: string;
  readonly actor: { readonly type: string; readonly id: string; readonly role?: string };
  readonly action: string;
  readonly decision?: string;
  readonly rule?: string;
  readonly target?: Readonly<Record<string, unknown>>;
  readonly hash: string;
}

export type ChainVerdictView =
  | { readonly ok: true; readonly count: number; readonly head: string }
  | { readonly ok: false; readonly count: number; readonly brokenAt: number; readonly reason: string };

export interface AuditTrailProps {
  readonly verdict?: ChainVerdictView;
  /** Newest first. */
  readonly entries: readonly AuditEntryView[];
  readonly now?: number;
}

const DECISION_TONE: Record<string, string> = { allow: 'success', mask: 'info', approval: 'warning', block: 'danger', deny: 'danger' };

const targetText = (t: AuditEntryView['target']): string => {
  if (t === undefined) return '';
  const op = typeof t.operationId === 'string' ? t.operationId : typeof t.element === 'string' ? t.element : '';
  const params = typeof t.pathParams === 'object' && t.pathParams !== null ? Object.values(t.pathParams as Record<string, unknown>).map(String).join(', ') : '';
  return [op, params].filter(Boolean).join(' · ');
};

export function AuditTrail({ verdict, entries, now = Date.now() }: AuditTrailProps): ReactNode {
  return (
    <Stack gap="xs" data-facet-element="audit">
      {verdict === undefined ? null : verdict.ok ? (
        <Alert color="success" variant="light" data-chain="verified" title="Audit chain verified">
          All {verdict.count} entries link up; none was changed, removed or reordered. Head <Text span ff="monospace" fz="xs">{verdict.head.slice(0, 16)}…</Text>
        </Alert>
      ) : (
        <Alert color="danger" variant="light" data-chain="broken" title="Audit chain broken">
          Entry #{verdict.brokenAt} does not verify: {verdict.reason}.
        </Alert>
      )}
      <Paper withBorder radius="md" style={{ overflow: 'auto', maxHeight: 360 }}>
        <Table verticalSpacing={6} fz="sm" stickyHeader>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>#</Table.Th>
              <Table.Th>When</Table.Th>
              <Table.Th>Who</Table.Th>
              <Table.Th>What</Table.Th>
              <Table.Th>Decision</Table.Th>
              <Table.Th>Rule</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {entries.map((e) => (
              <Table.Tr key={e.seq} data-seq={e.seq} data-action={e.action}>
                <Table.Td><Text ff="monospace" fz="xs">{e.seq}</Text></Table.Td>
                <Table.Td><Text fz="xs">{relativeTime(e.at, now)}</Text></Table.Td>
                <Table.Td><Text fz="xs" title={e.actor.id}>{e.actor.type === 'vendor' ? 'Vendor backend' : e.actor.id}{e.actor.role === undefined ? '' : ` (${e.actor.role})`}</Text></Table.Td>
                <Table.Td>
                  <Text fz="xs" fw={600}>{e.action}</Text>
                  <Text fz="xs" c="dimmed" ff="monospace">{targetText(e.target)}</Text>
                </Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{e.decision === undefined ? null : <Badge styles={{ root: { maxWidth: 'none', overflow: 'visible' }, label: { overflow: 'visible' } }} size="sm" variant="light" radius="sm" tt="none" color={DECISION_TONE[e.decision] ?? 'gray'}>{e.decision}</Badge>}</Table.Td>
                <Table.Td><Text ff="monospace" fz="xs" style={{ wordBreak: 'break-all' }}>{e.rule ?? ''}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Paper>
      <Group justify="flex-end"><Text fz="xs" c="dimmed">Showing the latest {entries.length} entries.</Text></Group>
    </Stack>
  );
}

// Pending and recent approval requests (the facet.approvals element). Data comes from the gateway;
// every value is rendered as text. Approve and Reject appear only where the gateway says this user
// may decide (never on their own requests).
import { Badge, Button, Group, Paper, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { relativeTime } from './format';

export type ApprovalState = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired';

export interface ApprovalView {
  readonly id: string;
  readonly label: string;
  readonly operationId: string;
  readonly pathParams: Readonly<Record<string, string>>;
  readonly requestedBy: { readonly userId: string; readonly role: string };
  readonly requestedAt: string;
  readonly status: ApprovalState;
  readonly approvers: readonly string[];
  readonly decidedBy?: { readonly userId: string; readonly role: string };
  readonly decidedAt?: string;
  readonly note?: string;
  readonly canDecide: boolean;
}

export interface ApprovalInboxProps {
  readonly approvals: readonly ApprovalView[];
  readonly onDecide?: (id: string, verdict: 'approve' | 'reject') => void;
  /** Request being decided right now. */
  readonly busyId?: string;
  /** Short names for targets ("hst_48695939" → "acme-app-01"), when the caller knows them. */
  readonly targetName?: (a: ApprovalView) => string | undefined;
  readonly now?: number;
}

const TONE: Record<ApprovalState, string> = { pending: 'warning', approved: 'info', executed: 'success', rejected: 'gray', failed: 'danger', expired: 'gray' };
const WORD: Record<ApprovalState, string> = { pending: 'Pending', approved: 'Approved', executed: 'Done', rejected: 'Rejected', failed: 'Failed', expired: 'Expired' };

export function ApprovalInbox({ approvals, onDecide, busyId, targetName, now = Date.now() }: ApprovalInboxProps): ReactNode {
  if (approvals.length === 0) {
    return (
      <Paper withBorder radius="md" p="lg" data-facet-element="approvals">
        <Text c="dimmed" fz="sm" ta="center">No approval requests.</Text>
      </Paper>
    );
  }
  return (
    <Stack gap="xs" data-facet-element="approvals">
      {approvals.map((a) => {
        const target = targetName?.(a) ?? Object.values(a.pathParams).join(', ');
        return (
          <Paper key={a.id} withBorder radius="md" p="md" data-approval-id={a.id} data-status={a.status}>
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap={4} style={{ minWidth: 0 }}>
                <Group gap="xs">
                  <Text fw={600}>{a.label}</Text>
                  {target === '' ? null : <Text ff="monospace" fz="sm">{target}</Text>}
                  <Badge color={TONE[a.status]} variant="light" radius="sm" tt="none">{WORD[a.status]}</Badge>
                </Group>
                <Text fz="sm" c="dimmed">
                  Requested by {a.requestedBy.userId} ({a.requestedBy.role}) {relativeTime(a.requestedAt, now)}
                  {a.status === 'pending' ? ` · needs ${a.approvers.join(' or ')}` : ''}
                </Text>
                {a.decidedBy === undefined || a.decidedAt === undefined ? null : (
                  <Text fz="sm" c="dimmed">
                    {a.status === 'rejected' ? 'Rejected' : 'Approved'} by {a.decidedBy.userId} ({a.decidedBy.role}) {relativeTime(a.decidedAt, now)}
                    {a.note === undefined ? '' : `: “${a.note}”`}
                  </Text>
                )}
              </Stack>
              {a.status === 'pending' && a.canDecide && onDecide !== undefined ? (
                <Group gap="xs" wrap="nowrap">
                  <Button size="xs" variant="default" disabled={busyId !== undefined} onClick={() => onDecide(a.id, 'reject')}>Reject</Button>
                  <Button size="xs" color="danger" loading={busyId === a.id} disabled={busyId !== undefined && busyId !== a.id} onClick={() => onDecide(a.id, 'approve')}>
                    Approve and run
                  </Button>
                </Group>
              ) : a.status === 'pending' ? (
                <Text fz="xs" c="dimmed" ta="right" maw={160}>
                  {a.canDecide ? '' : 'Waiting for an approver'}
                </Text>
              ) : null}
            </Group>
          </Paper>
        );
      })}
    </Stack>
  );
}

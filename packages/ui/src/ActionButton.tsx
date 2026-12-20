// An action from the spec, in one of its policy states. The label and the call come from the same
// operation (principle 4); the state comes from policy (deny by default, approval for destructive).
import { Badge, Button, Group, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import type { Action } from '@facet/spec-parser';

export type ActionState =
  /** Policy allows it: runs on click (destructive ones confirm first). */
  | 'allow'
  /** Policy requires approval: click opens a request, nothing runs yet. */
  | 'approval'
  /** Policy blocks it: shown disabled with the reason. */
  | 'block'
  | 'running'
  | 'requested';

export interface ActionButtonProps {
  readonly action: Pick<Action, 'label' | 'destructive' | 'description' | 'operationId' | 'method' | 'path' | 'policyReason'>;
  readonly state: ActionState;
  /** The subject, for the confirmation text ("acme-ws-0142"). Text only. */
  readonly target?: string;
  /** Called after confirmation: run (allow) or request approval (approval). */
  readonly onConfirm?: (kind: 'run' | 'request') => void;
  readonly reason?: string;
  readonly size?: 'xs' | 'sm' | 'md';
  /** Confirm here first (default). Off when the caller shows its own confirmation, as the element core does. */
  readonly confirm?: boolean;
}

export function ActionButton({ action, state, target, onConfirm, reason, size = 'sm', confirm: confirmFirst = true }: ActionButtonProps): ReactNode {
  const [open, setOpen] = useState(false);
  const color = action.destructive ? 'danger' : 'accent';
  const common = { size, color, 'data-operation': action.operationId, 'data-state': state } as const;

  if (state === 'block') {
    return (
      <Tooltip label={reason ?? 'Not available under the current policy.'} withArrow multiline w={240}>
        {/* A disabled button gets no pointer events; the wrapper keeps the tooltip reachable. */}
        <span tabIndex={0} aria-label={`${action.label}: not available`}>
          <Button {...common} variant="default" disabled>{action.label}</Button>
        </span>
      </Tooltip>
    );
  }

  const kind: 'run' | 'request' = state === 'approval' || state === 'requested' ? 'request' : 'run';
  const confirmNeeded = confirmFirst && (kind === 'request' || action.destructive);
  const confirm = (): void => {
    setOpen(false);
    onConfirm?.(kind);
  };

  return (
    <>
      <Button
        {...common}
        variant={action.destructive ? 'light' : 'filled'}
        loading={state === 'running'}
        disabled={state === 'requested'}
        onClick={() => (confirmNeeded ? setOpen(true) : onConfirm?.(kind))}
        rightSection={
          state === 'approval' ? (
            <Badge size="xs" variant="filled" color="warning" radius="sm" tt="none">Needs approval</Badge>
          ) : state === 'requested' ? (
            <Badge size="xs" variant="outline" color="warning" radius="sm" tt="none">Requested</Badge>
          ) : undefined
        }
      >
        {action.label}
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={kind === 'request' ? `Request approval: ${action.label}` : `${action.label}?`} centered>
        <Stack gap="sm">
          {target === undefined ? null : (
            <Text fz="sm">
              Target: <Text span fw={600}>{target}</Text>
            </Text>
          )}
          {action.description === undefined ? null : <Text fz="sm" c="dimmed">{action.description}</Text>}
          <Text fz="sm">
            {kind === 'request'
              ? 'This action needs approval. Your request goes to an approver; nothing changes until they approve it.'
              : 'This action changes the system. Continue?'}
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
            <Button color={color} onClick={confirm} data-confirm={action.operationId}>
              {kind === 'request' ? 'Request approval' : action.label}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

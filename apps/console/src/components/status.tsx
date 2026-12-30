// Status words and their badge, in one place, so the same state reads the same on every page.
import type * as React from 'react';
import { Badge } from '@facet/ui';

export type StatusVariant = 'allow' | 'approval' | 'deny' | 'redacted' | 'mono';

/** An integration's health, as the checks report it. */
export const HEALTH: Record<'ok' | 'warn' | 'down', { variant: StatusVariant; label: string }> = {
  ok: { variant: 'allow', label: 'answering' },
  warn: { variant: 'approval', label: 'needs attention' },
  down: { variant: 'deny', label: 'not answering' },
};

export function HealthBadge({ status, ...props }: { status: 'ok' | 'warn' | 'down' } & Omit<React.ComponentProps<typeof Badge>, 'variant' | 'children'>) {
  const h = HEALTH[status];
  return <Badge variant={h.variant} {...props}>{h.label}</Badge>;
}

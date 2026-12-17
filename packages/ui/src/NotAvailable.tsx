// The state an element shows when a policy check fails (principle 2a): clear, and never partial data.
import { Paper, Stack, Text, ThemeIcon } from '@mantine/core';
import type { ReactNode } from 'react';

export interface NotAvailableProps {
  readonly title?: string;
  /** Plain-language reason, safe to show the viewer (no rule internals). */
  readonly reason: string;
}

export function NotAvailable({ title = 'Not available', reason }: NotAvailableProps): ReactNode {
  return (
    <Paper withBorder p="lg" radius="md" role="status" data-facet-state="not-available">
      <Stack align="center" gap={6}>
        <ThemeIcon variant="light" color="gray" radius="xl" size="lg" aria-hidden>
          <span style={{ fontWeight: 700 }}>–</span>
        </ThemeIcon>
        <Text fw={600}>{title}</Text>
        <Text fz="sm" c="dimmed" ta="center" maw={360}>{reason}</Text>
      </Stack>
    </Paper>
  );
}

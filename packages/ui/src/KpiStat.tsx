import { Group, Paper, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { formatNumber, type Tone } from './format';

export interface KpiStatProps {
  readonly label: string;
  readonly value: number | string;
  readonly hint?: string;
  readonly tone?: Tone;
  /** Change since the previous period, e.g. +3 or -12. */
  readonly delta?: number;
  /** Is a rising number good (resolved alerts) or bad (open criticals)? */
  readonly higherIsBetter?: boolean;
}

export function KpiStat({ label, value, hint, tone = 'gray', delta, higherIsBetter = false }: KpiStatProps): ReactNode {
  const deltaTone: Tone = delta === undefined || delta === 0 ? 'gray' : delta > 0 === higherIsBetter ? 'success' : 'danger';
  return (
    <Paper withBorder p="md" radius="md" data-tone={tone}>
      <Text fz="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{label}</Text>
      <Group gap="xs" align="baseline" mt={4}>
        <Text fz={28} fw={700} lh={1.1} {...(tone === 'gray' ? {} : { c: `${tone}.6` })}>
          {typeof value === 'number' ? formatNumber(value) : value}
        </Text>
        {delta === undefined ? null : (
          <Text fz="sm" fw={600} c={deltaTone === 'gray' ? 'dimmed' : `${deltaTone}.6`}>
            {delta > 0 ? '+' : ''}{formatNumber(delta)}
          </Text>
        )}
      </Group>
      {hint === undefined ? null : <Text fz="xs" c="dimmed" mt={4}>{hint}</Text>}
    </Paper>
  );
}

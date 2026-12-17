// One value, rendered by its field kind. Text only: no HTML from API data, no links built from it.
import { Badge, Code, Group, Progress, Text, Tooltip } from '@mantine/core';
import type { ReactNode } from 'react';
import type { Field } from '@facet/spec-parser';
import { absoluteTime, badgeTone, formatNumber, meterTone, toText } from './format';

export interface FieldValueProps {
  readonly field: Field;
  readonly value: unknown;
  /** Clock for relative times; injectable for stable screenshots. */
  readonly now?: number;
}

const EMPTY = '—';

export function FieldValue({ field, value, now = Date.now() }: FieldValueProps): ReactNode {
  if (value === null || value === undefined || value === '') {
    return <Text span c="dimmed" fz="sm">{EMPTY}</Text>;
  }
  if (field.sensitive) {
    return <Text span c="dimmed" fz="sm" aria-label={`${field.label} hidden`}>••••••</Text>;
  }
  switch (field.kind) {
    case 'badge':
      return (
        <Badge color={badgeTone(value)} variant="light" radius="sm" tt="none" data-tone={badgeTone(value)}>
          {String(value)}
        </Badge>
      );
    case 'meter': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return <Text span fz="sm">{String(value)}</Text>;
      const pct = Math.max(0, Math.min(100, ((n - (field.minimum ?? 0)) / ((field.maximum ?? 100) - (field.minimum ?? 0))) * 100));
      return (
        <Group gap={8} wrap="nowrap" miw={96}>
          <Progress value={pct} color={meterTone(n)} size="sm" w={56} aria-label={`${field.label} ${formatNumber(n)}`} />
          <Text span fz="sm" ff="monospace" data-tone={meterTone(n)}>{formatNumber(n)}</Text>
        </Group>
      );
    }
    case 'time': {
      const text = toText(field, value, now);
      return typeof value === 'string' ? (
        <Tooltip label={absoluteTime(value)} withArrow>
          <Text span fz="sm" component="time" dateTime={value}>{text}</Text>
        </Tooltip>
      ) : (
        <Text span fz="sm">{text}</Text>
      );
    }
    case 'ip':
    case 'id':
      return <Code fz="xs">{String(value)}</Code>;
    case 'boolean':
      return <Badge variant="outline" color={value === true ? 'success' : 'gray'} radius="sm" tt="none">{toText(field, value)}</Badge>;
    case 'list':
      return Array.isArray(value) ? (
        <Group gap={4}>
          {value.slice(0, 4).map((v, i) => (
            <Badge key={`${String(i)}-${String(v)}`} variant="default" radius="sm" tt="none" fw={400}>
              {typeof v === 'object' ? '…' : String(v)}
            </Badge>
          ))}
          {value.length > 4 ? <Text span fz="xs" c="dimmed">+{value.length - 4}</Text> : null}
        </Group>
      ) : (
        <Text span fz="sm">{String(value)}</Text>
      );
    default:
      return <Text span fz="sm" lineClamp={3}>{toText(field, value, now)}</Text>;
  }
}

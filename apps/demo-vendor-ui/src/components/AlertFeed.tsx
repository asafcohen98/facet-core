import { Button, Tag, Tile } from '@carbon/react';
import { formatRelative } from '../format';

/** Halvard UI severity levels: sev1 is the most urgent. */
export type AlertLevel = 'sev1' | 'sev2' | 'sev3' | 'sev4' | 'sev5';

export interface AlertItem {
  /** Unique key of the alert. */
  key: string;
  /** Urgency, sev1 (most urgent) to sev5 (informational). */
  level: AlertLevel;
  /** One-line summary. */
  heading: string;
  /** MITRE ATT&CK technique id, e.g. T1059.001. */
  mitreId: string;
  /** Name of the affected device. */
  asset: string;
  /** When the alert was raised (ISO 8601). */
  raisedAt: string;
  /** Full details. Shown as plain text, never as markup. */
  summary: string;
  /** False once the alert has been handled. */
  open: boolean;
}

export interface AlertFeedProps {
  /** Alerts to show, in display order. */
  items: AlertItem[];
  /** Heading above the feed. */
  title?: string;
  /** Show at most this many alerts. */
  maxItems?: number;
  /** Fired when the user marks an open alert as handled. */
  onAcknowledge?: (key: string) => void;
  /** Reference time for "5 min ago" labels; defaults to now. */
  now?: number;
}

const levelTag: Record<AlertLevel, { text: string; type: 'red' | 'magenta' | 'purple' | 'blue' | 'gray' }> = {
  sev1: { text: 'Sev 1', type: 'red' },
  sev2: { text: 'Sev 2', type: 'magenta' },
  sev3: { text: 'Sev 3', type: 'purple' },
  sev4: { text: 'Sev 4', type: 'blue' },
  sev5: { text: 'Info', type: 'gray' },
};

/** A vertical feed of alerts, most important information first. */
export function AlertFeed({ items, title = 'Alerts', maxItems, onAcknowledge, now }: AlertFeedProps) {
  const shown = maxItems ? items.slice(0, maxItems) : items;
  return (
    <section className="hv-alert-feed" aria-label={title} style={{ maxWidth: 720 }}>
      <h3 style={{ marginBottom: 12 }}>{title}</h3>
      {shown.length === 0 ? <p>No alerts.</p> : null}
      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {shown.map((a) => (
          <li key={a.key}>
            <Tile>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Tag type={levelTag[a.level].type} size="sm">
                  {levelTag[a.level].text}
                </Tag>
                <strong style={{ overflowWrap: 'anywhere' }}>{a.heading}</strong>
                {!a.open ? <Tag type="green" size="sm">Handled</Tag> : null}
              </div>
              <p style={{ margin: '8px 0', overflowWrap: 'anywhere' }}>{a.summary}</p>
              <div style={{ display: 'flex', gap: 16, color: 'var(--cds-text-secondary)', fontSize: 12, alignItems: 'center' }}>
                <span>{a.asset}</span>
                <span>{a.mitreId}</span>
                <time dateTime={a.raisedAt}>{formatRelative(a.raisedAt, now)}</time>
                {a.open && onAcknowledge ? (
                  <Button kind="ghost" size="sm" onClick={() => onAcknowledge(a.key)} style={{ marginLeft: 'auto' }}>
                    Acknowledge
                  </Button>
                ) : null}
              </div>
            </Tile>
          </li>
        ))}
      </ol>
    </section>
  );
}

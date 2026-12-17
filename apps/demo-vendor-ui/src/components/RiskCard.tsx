import { Button, ProgressBar, Tag, Tile } from '@carbon/react';
import { clampScore, riskBand, riskTagType } from '../format';

export interface RiskCardProps {
  /** Name of the device the score belongs to. */
  name: string;
  /** Risk score, 0 (no known risk) to 100 (critical). */
  score: number;
  /** Optional context under the name, e.g. the operating system. */
  caption?: string;
  /** Direction of the score over the last 7 days. */
  trend?: 'up' | 'down' | 'flat';
  /** Fired when the user asks to investigate the device. */
  onInvestigate?: () => void;
}

const trendText = { up: 'Rising this week', down: 'Falling this week', flat: 'Stable this week' } as const;

/** A single device's risk, as a score, band and meter. */
export function RiskCard({ name, score, caption, trend, onInvestigate }: RiskCardProps) {
  const value = clampScore(score);
  const band = riskBand(value);
  return (
    <Tile className="hv-risk-card" style={{ maxWidth: 320 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <h4 style={{ margin: 0, overflowWrap: 'anywhere' }}>{name}</h4>
        <Tag type={riskTagType[band]} size="sm">
          {band}
        </Tag>
      </div>
      {caption ? <p style={{ margin: '4px 0 0', color: 'var(--cds-text-secondary)' }}>{caption}</p> : null}
      <p style={{ fontSize: 42, lineHeight: 1.1, margin: '16px 0 8px' }} aria-label={`Risk score ${value} out of 100`}>
        {value}
        <span style={{ fontSize: 16, color: 'var(--cds-text-secondary)' }}> / 100</span>
      </p>
      <ProgressBar label="Risk" hideLabel value={value} max={100} size="small" />
      {trend ? <p style={{ marginTop: 8, color: 'var(--cds-text-secondary)' }}>{trendText[trend]}</p> : null}
      {onInvestigate ? (
        <Button kind="ghost" size="sm" onClick={onInvestigate} style={{ marginTop: 8 }}>
          Investigate
        </Button>
      ) : null}
    </Tile>
  );
}

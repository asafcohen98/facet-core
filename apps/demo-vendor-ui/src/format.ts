/** Pure display helpers shared by the components. */

/** "just now", "12 min ago", "3 h ago", "5 d ago". Future times read as "just now". */
export function formatRelative(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 'unknown';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export type RiskBand = 'low' | 'elevated' | 'high' | 'critical';

/** Halvard's risk bands: 0-29 low, 30-59 elevated, 60-84 high, 85-100 critical. */
export function riskBand(score: number): RiskBand {
  if (score >= 85) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'elevated';
  return 'low';
}

/** Carbon Tag colours per band. */
export const riskTagType: Record<RiskBand, 'green' | 'teal' | 'magenta' | 'red'> = {
  low: 'green',
  elevated: 'teal',
  high: 'magenta',
  critical: 'red',
};

/** Clamps to 0-100 and rounds, so bad input never breaks a meter. */
export const clampScore = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0);

// A tiny component library used only by the contracts tests.
export type Tone = 'calm' | 'loud';

export interface Point {
  /** Horizontal position. */
  x: number;
  y?: number;
  meta: { label: string; tags: string[] };
}

export interface ChartProps {
  /** Points to plot. */
  points: Point[];
  /** Colour mood. */
  tone?: Tone;
  /** Size in pixels. */
  size?: 1 | 2 | 3;
  visible?: boolean;
  /** Free text the designers restrict in Storybook. */
  variant?: string;
  /** Fired when a point is picked. */
  onPick?: (index: number, point: Point) => void;
  onClear: () => void;
  /** Rendered as-is; not bindable. */
  footer?: Date;
}

/** Plots points. */
export function Chart({ points, tone = 'calm' }: ChartProps) {
  return points.length > 0 && tone ? null : null; // a component body; JSX not needed for the contract
}

/** Not a component: lower-case helper. */
export function format(n: number): string {
  return String(n);
}

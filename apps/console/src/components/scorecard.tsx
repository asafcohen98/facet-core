import type * as React from 'react';
import { cn } from '@facet/ui';

export type Mark = boolean | undefined;

/**
 * One segment per criterion, in order: met, not met yet, or not measured. The pilot's whole result at a
 * glance, and the one strong element on the overview.
 */
export function ScoreMeter({ marks, className }: { marks: readonly Mark[]; className?: string }) {
  const met = marks.filter((m) => m === true).length;
  return (
    <div data-slot="score-meter" role="img" aria-label={`${String(met)} of ${String(marks.length)}`} className={cn('flex gap-1', className)}>
      {marks.map((m, i) => (
        <span key={i} data-state={m === true ? 'met' : m === false ? 'open' : 'unmeasured'}
          className="h-2 flex-1 rounded-full data-[state=met]:bg-allow data-[state=open]:bg-approval/70 data-[state=unmeasured]:bg-muted" />
      ))}
    </div>
  );
}

/** The headline of a scorecard: "3 of 5", with what is counted beside it. */
export function ScoreHeadline({ met, total, children }: { met: number; total: number; children: React.ReactNode }) {
  return (
    <div data-slot="score-headline" className="flex items-baseline gap-3">
      <span className="text-4xl font-semibold tracking-tight tabular-nums">{met}<span className="text-muted-foreground"> of {total}</span></span>
      <span className="text-muted-foreground text-sm">{children}</span>
    </div>
  );
}

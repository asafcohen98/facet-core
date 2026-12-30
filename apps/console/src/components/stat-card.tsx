import type * as React from 'react';
import { cn } from '@facet/ui';

/**
 * Headline numbers as one strip divided by hairlines, not a row of separate cards: they are one set of
 * facts about one period, read left to right.
 */
export function StatGrid({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section data-slot="stat-grid" aria-label="Totals"
      className={cn('bg-border grid grid-cols-2 gap-px overflow-hidden rounded-md border lg:grid-cols-4', className)} {...props} />
  );
}

/** One number in a StatGrid. `hint` is a quiet line under the label (a unit, a comparison). */
export function StatCard({ label, value, hint }: { label: React.ReactNode; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div data-slot="stat-card" className="bg-card grid content-start gap-1 px-5 py-4">
      <div className="text-muted-foreground text-sm">{label}</div>
      <div className="text-3xl font-semibold tracking-tight tabular-nums">{value ?? '–'}</div>
      {hint !== undefined && <div className="text-muted-foreground text-xs">{hint}</div>}
    </div>
  );
}

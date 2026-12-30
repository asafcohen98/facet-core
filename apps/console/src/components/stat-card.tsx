import type * as React from 'react';
import { Card, cn } from '@facet/ui';

/** One headline number. Put two to four in a StatGrid. */
export function StatCard({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <Card data-slot="stat-card" className="gap-0 p-4">
      <div className="text-3xl font-semibold tabular-nums">{value ?? '–'}</div>
      <div className="text-muted-foreground text-sm">{label}</div>
    </Card>
  );
}

export function StatGrid({ className, ...props }: React.ComponentProps<'section'>) {
  return <section data-slot="stat-grid" aria-label="Totals" className={cn('grid grid-cols-2 gap-3 lg:grid-cols-4', className)} {...props} />;
}

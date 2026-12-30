import { Card, CardContent, CardHeader, Skeleton, cn } from '@facet/ui';

/** Cards that stand in for a page's cards while its first read is on the way. */
export function CardsSkeleton({ count = 2, columns = 2, className }: { count?: number; columns?: 1 | 2; className?: string }) {
  return (
    <div data-slot="cards-skeleton" className={cn('grid gap-3', columns === 2 && 'md:grid-cols-2', className)}>
      {Array.from({ length: count }, (_, i) => (
        <Card key={i}>
          <CardHeader className="gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-24" /></CardHeader>
          <CardContent className="grid gap-2"><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-2/3" /></CardContent>
        </Card>
      ))}
    </div>
  );
}

/** The console's frame while it checks who is signed in. */
export function ShellSkeleton() {
  return (
    <div data-slot="shell-skeleton" className="min-h-svh md:grid md:grid-cols-[14.75rem_minmax(0,1fr)]" aria-busy>
      <div className="bg-sidebar border-sidebar-border hidden gap-3 border-r p-4 md:grid md:content-start">
        <Skeleton className="h-7 w-28" />
        <Skeleton className="mt-3 h-9 w-full" />
        {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}
      </div>
      <div className="grid content-start gap-5 px-5 py-6 md:px-8">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <Skeleton className="h-24 w-full" />
        <CardsSkeleton />
      </div>
    </div>
  );
}

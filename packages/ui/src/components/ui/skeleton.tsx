import * as React from 'react';
import { cn } from '../../lib/utils';

/** shadcn/ui's Skeleton: the shape of content that is still loading. */
function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="skeleton" aria-hidden className={cn('bg-accent animate-pulse rounded-md', className)} {...props} />;
}
export { Skeleton };

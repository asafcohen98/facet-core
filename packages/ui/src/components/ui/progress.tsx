import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * shadcn/ui's Progress without the Radix dependency. `value` is 0 to 100. Colour the bar with the
 * indicator slot, e.g. `className="[&>[data-slot=progress-indicator]]:bg-allow"`.
 */
function Progress({ value, className, ...props }: Omit<React.ComponentProps<'div'>, 'children'> & { value: number }) {
  const v = Math.min(100, Math.max(0, value));
  return (
    <div data-slot="progress" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}
      className={cn('bg-primary/20 relative h-2 w-full overflow-hidden rounded-full', className)} {...props}>
      <div data-slot="progress-indicator" className="bg-primary h-full w-full flex-1 transition-all" style={{ transform: `translateX(-${String(100 - v)}%)` }} />
    </div>
  );
}
export { Progress };

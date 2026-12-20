import * as React from 'react';
import * as SeparatorPrimitive from '@radix-ui/react-separator';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '../../lib/utils';

function Separator({ className, orientation = 'horizontal', ...props }: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return <SeparatorPrimitive.Root decorative orientation={orientation} className={cn('bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px', className)} {...props} />;
}
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root className={cn('peer data-[state=checked]:bg-primary data-[state=unchecked]:bg-input focus-visible:border-ring focus-visible:ring-ring/50 dark:data-[state=unchecked]:bg-input/80 inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50', className)} {...props}>
      <SwitchPrimitive.Thumb className="bg-background pointer-events-none block size-4 rounded-full ring-0 transition-transform data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0" />
    </SwitchPrimitive.Root>
  );
}
function Progress({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn('bg-primary/20 relative h-2 w-full overflow-hidden rounded-full', className)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className="bg-primary h-full transition-all" style={{ width: `${value}%` }} />
    </div>
  );
}
function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return <kbd className={cn('bg-muted text-muted-foreground pointer-events-none inline-flex h-5 min-w-5 items-center justify-center gap-1 rounded-sm px-1 font-sans text-xs font-medium select-none', className)} {...props} />;
}
function Table({ className, ...props }: React.ComponentProps<'table'>) {
  return (
    <div className="relative w-full overflow-x-auto">
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}
function TableHeader({ className, ...p }: React.ComponentProps<'thead'>) { return <thead className={cn('[&_tr]:border-b', className)} {...p} />; }
function TableBody({ className, ...p }: React.ComponentProps<'tbody'>) { return <tbody className={cn('[&_tr:last-child]:border-0', className)} {...p} />; }
function TableRow({ className, ...p }: React.ComponentProps<'tr'>) { return <tr className={cn('hover:bg-muted/50 data-[state=selected]:bg-muted border-b transition-colors', className)} {...p} />; }
function TableHead({ className, ...p }: React.ComponentProps<'th'>) { return <th className={cn('text-muted-foreground h-10 px-3 text-left align-middle font-medium whitespace-nowrap', className)} {...p} />; }
function TableCell({ className, ...p }: React.ComponentProps<'td'>) { return <td className={cn('p-3 align-middle', className)} {...p} />; }
export { Separator, Switch, Progress, Kbd, Table, TableHeader, TableBody, TableRow, TableHead, TableCell };

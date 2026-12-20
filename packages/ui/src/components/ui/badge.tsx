import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const badgeVariants = cva(
  'inline-flex items-center justify-center rounded-sm border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        destructive: 'border-transparent bg-destructive/10 text-destructive',
        outline: 'text-foreground',
        /* Gate states: 11px uppercase monospace pills with a 1px border (Cordon brand). */
        allow: 'font-mono text-[11px] uppercase tracking-wide border-allow/40 bg-allow-bg text-allow',
        approval: 'font-mono text-[11px] uppercase tracking-wide border-approval/40 bg-approval-bg text-approval',
        deny: 'font-mono text-[11px] uppercase tracking-wide border-deny/40 bg-deny-bg text-deny',
        redacted: 'font-mono text-[11px] uppercase tracking-wide border-redacted/40 bg-redacted-bg text-redacted',
        mono: 'font-mono text-[11px] uppercase tracking-wide border-border bg-muted text-muted-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

function Badge({ className, variant, ...props }: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
